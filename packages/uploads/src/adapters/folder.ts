import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { StorageError, type ObjectStorageAdapter, type StorageBody, type StorageObjectHead } from '../storage.js'

const MAX_HEAD_BYTES = 16_384
const RECORD = /^[0-9a-f]{64}\.blob$/

/** The name is a hash of the key, so a key can never lead out of the folder. */
function recordOf(key: string): string {
  // Half of a character has no bytes of its own, so two such keys would get the same hash.
  if (!key || /\p{Surrogate}/u.test(key)) throw new StorageError('invalid_key', 'A file needs a key of whole characters')
  return `${createHash('sha256').update(key).digest('hex')}.blob`
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

async function* chunksOf(body: StorageBody): AsyncGenerator<Uint8Array> {
  if (body instanceof ArrayBuffer) {
    yield new Uint8Array(body)
  } else if (ArrayBuffer.isView(body)) {
    yield new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  } else {
    const stream: ReadableStream<Uint8Array> = body instanceof Blob ? body.stream() : body
    const reader = stream.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        if (!(value instanceof Uint8Array)) throw new TypeError('The stream has to give bytes, as Uint8Array')
        yield value
      }
    } finally {
      void reader.cancel().catch(() => undefined)
    }
  }
}

async function writeAll(file: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  for (let done = 0; done < bytes.length;) {
    done += (await file.write(bytes, done, bytes.length - done, position + done)).bytesWritten
  }
}

async function readAll(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length)
  for (let done = 0; done < length;) {
    const { bytesRead } = await file.read(bytes, done, length - done, position + done)
    if (bytesRead === 0) throw new Error('The file ends too early')
    done += bytesRead
  }
  return bytes
}

/**
 * Keeps files in a folder of your own server, such as a volume of a container. For one server, or for several that share the folder.
 *
 * A file on the disk is a record: 4 bytes with the length of the head, the head as JSON, then the bytes. It is written next to its place and
 * then moved there, so a reader gets the old file or the new one, never half of one.
 */
export function folder(directory: string): ObjectStorageAdapter {
  if (!directory) throw new TypeError('folder needs the path of a folder')
  const root = resolve(directory)

  /** Null when there is no such record. Whoever calls this closes the file. */
  async function openRecord(name: string): Promise<{ file: FileHandle; head: StorageObjectHead; start: number } | null> {
    let file: FileHandle
    try {
      file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW)
    } catch (error) {
      const code = codeOf(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      throw new StorageError('backend', `${name} can not be opened (${code})`)
    }
    try {
      const { size } = await file.stat()
      const length = (await readAll(file, 4, 0)).readUInt32BE()
      if (length > MAX_HEAD_BYTES) throw new Error('The head is too long')
      const head = JSON.parse((await readAll(file, length, 4)).toString('utf8')) as StorageObjectHead
      const start = 4 + length
      if (recordOf(head.key) !== name || head.size !== size - start) throw new Error('The head belongs to another file')
      return { file, head, start }
    } catch (error) {
      await file.close()
      throw new StorageError('backend', `${name} is damaged: ${(error as Error).message}`)
    }
  }

  async function headOf(name: string): Promise<StorageObjectHead | null> {
    const record = await openRecord(name)
    await record?.file.close()
    return record && record.head
  }

  return {
    async put(key, body, options) {
      const name = recordOf(key)
      const version = randomUUID()
      const { contentType, customMetadata } = options ?? {}
      const headWith = (size: number, etag: string) =>
        Buffer.from(JSON.stringify({ key, size, etag, version, uploadedAt: Date.now(), contentType, customMetadata }))
      // The head stands before the bytes, but its size and hash are known after them. So it gets room for the longest one, filled up with spaces.
      const room = headWith(Number.MAX_SAFE_INTEGER, '0'.repeat(64)).length
      if (room > MAX_HEAD_BYTES) throw new StorageError('backend', 'The key and the metadata are too long together')
      const pending = join(root, `.${version}.tmp`)
      try {
        await mkdir(root, { recursive: true, mode: 0o700 })
        const file = await open(pending, 'wx', 0o600)
        const hash = createHash('sha256')
        let size = 0
        let etag: string
        try {
          for await (const chunk of chunksOf(body)) {
            hash.update(chunk)
            await writeAll(file, chunk, 4 + room + size)
            size += chunk.length
          }
          etag = hash.digest('hex')
          const start = Buffer.alloc(4 + room, ' ')
          start.writeUInt32BE(room)
          headWith(size, etag).copy(start, 4)
          await writeAll(file, start, 0)
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(pending, join(root, name))
        return { key, size, etag, version }
      } catch (error) {
        const code = codeOf(error)
        throw code === undefined ? error : new StorageError('backend', `The folder does not take the file (${code})`)
      } finally {
        await rm(pending, { force: true }).catch(() => undefined)
      }
    },

    async head(key) {
      return headOf(recordOf(key))
    },

    async get(key) {
      const record = await openRecord(recordOf(key))
      if (!record) return null
      // Closes the file at the end, or when the reader stops.
      const stream = record.file.createReadStream({ start: record.start })
      return { ...record.head, body: Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array> }
    },

    async delete(key) {
      const name = recordOf(key)
      try {
        await rm(join(root, name), { force: true })
      } catch (error) {
        throw new StorageError('backend', `${name} can not be deleted (${codeOf(error)})`)
      }
    },

    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      let names: string[]
      try {
        names = await readdir(root)
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return { objects: [] }
        throw new StorageError('backend', `The folder can not be read (${codeOf(error)})`)
      }
      const found: StorageObjectHead[] = []
      for (const name of names) {
        const head = RECORD.test(name) ? await headOf(name) : null
        if (head?.key.startsWith(prefix) && (cursor === undefined || head.key > cursor)) found.push(head)
      }
      found.sort((a, b) => (a.key < b.key ? -1 : 1))
      const objects = found.slice(0, Math.min(Math.max(Math.trunc(limit) || 1, 1), 1000))
      return { objects, cursor: objects.length < found.length ? objects.at(-1)!.key : undefined }
    },
  }
}

export { StorageError }
