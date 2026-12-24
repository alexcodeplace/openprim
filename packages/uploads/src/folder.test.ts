import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { folder } from './folder.js'
import { runObjectStorageConformance } from './storage-conformance.js'

const base = mkdtempSync(join(tmpdir(), 'uploads-folder-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))
let count = 0
const newPath = () => join(base, String(count++), 'media')

runObjectStorageConformance('folder', () => folder(newPath()))

describe('folder', () => {
  it('stays inside the folder with every key', async () => {
    const path = newPath()
    const store = folder(path)
    const keys = ['../out.txt', '/etc/out.txt', 'a/../../b', 'ä\u{1f600}', 'x'.repeat(2000), '.', 'a\0b']
    for (const [index, key] of keys.entries()) await store.put(key, new Uint8Array(index + 1))
    for (const [index, key] of keys.entries()) expect(await store.head(key)).toMatchObject({ key, size: index + 1 })
    expect(await readdir(join(path, '..'))).toEqual(['media'])
    expect((await readdir(path)).every((name) => /^[0-9a-f]{64}\.blob$/.test(name))).toBe(true)
    expect((await store.list()).objects.map(({ key }) => key).sort()).toEqual([...keys].sort())
    for (const key of ['', 'a\ud800']) await expect(store.put(key, new Uint8Array(1))).rejects.toMatchObject({ code: 'invalid_key' })
  })

  it('keeps everything over a restart, for its own user only', async () => {
    const path = newPath()
    const put = await folder(path).put('a.png', new Uint8Array([1, 2, 3]), { contentType: 'image/png', customMetadata: { owner: 'ann' } })
    const head = { key: 'a.png', size: 3, etag: put.etag, version: put.version, contentType: 'image/png', customMetadata: { owner: 'ann' }, uploadedAt: expect.any(Number) }
    expect(await folder(path).head('a.png')).toEqual(head)
    const [name] = await readdir(path)
    expect((await stat(join(path, name!))).mode & 0o777).toBe(0o600)
  })

  it('leaves the old file and nothing else when an upload breaks off', async () => {
    const path = newPath()
    const store = folder(path)
    await store.put('a', new Uint8Array([1]))
    let sent = false
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error('the visitor left'))
        else controller.enqueue(new Uint8Array(100))
        sent = true
      },
    })
    await expect(store.put('a', broken)).rejects.toThrow('the visitor left')
    expect(await store.head('a')).toMatchObject({ size: 1 })
    expect(await readdir(path)).toHaveLength(1)
  })

  it('gives a reader the file that it opened, also when another one takes its place', async () => {
    const store = folder(newPath())
    await store.put('a', new Blob(['old']))
    const before = await store.get('a')
    await store.put('a', new Blob(['new one']))
    expect(await new Response(before!.body).text()).toBe('old')
    expect(await new Response((await store.get('a'))!.body).text()).toBe('new one')
  })

  it('reads a record whose head is not filled up', async () => {
    const path = newPath()
    const store = folder(path)
    await store.put('a', new Uint8Array(0))
    const [name] = await readdir(path)
    const head = Buffer.from(JSON.stringify({ key: 'a', size: 2, etag: 'x' }))
    const length = Buffer.alloc(4)
    length.writeUInt32BE(head.length)
    await writeFile(join(path, name!), Buffer.concat([length, head, Buffer.from('hi')]))
    expect(await new Response((await store.get('a'))!.body).text()).toBe('hi')
  })

  it('says which record is damaged, and does not follow a link', async () => {
    const path = newPath()
    const store = folder(path)
    await store.put('a', new Uint8Array(10))
    const [name] = await readdir(path)
    const whole = await readFile(join(path, name!))
    for (const damaged of [whole.subarray(0, whole.length - 1), whole.subarray(0, 2), Buffer.alloc(0), Buffer.alloc(100, 0xff)]) {
      await writeFile(join(path, name!), damaged)
      await expect(store.get('a')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining(name!) })
      await expect(store.list()).rejects.toMatchObject({ code: 'backend' })
    }
    await store.delete('a')
    const secret = join(base, 'secret')
    await writeFile(secret, whole)
    await symlink(secret, join(path, name!))
    await expect(store.get('a')).rejects.toMatchObject({ code: 'backend' })
  })

  it('is empty before the first file, and needs a path', async () => {
    const store = folder(newPath())
    expect(await store.list()).toEqual({ objects: [] })
    expect(await store.get('a')).toBeNull()
    await expect(store.delete('a')).resolves.toBeUndefined()
    expect(() => folder('')).toThrow(TypeError)
  })
})
