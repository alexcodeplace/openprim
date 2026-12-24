import { fromBase64, hmacSign, hmacVerify, toBase64Url } from '@openprim/util/crypto'
import type { VisitorLimit } from '@openprim/util/rate-limit'
import { takeBytes } from './bytes.js'
import { parseImageDimensions } from './image-dimensions.js'
import { detectMimeFromMagicBytes, type DetectedImageMime } from './magic-bytes.js'
import { checkStorageQuota } from './quota.js'
import { assertExactStorageKey, type ObjectStorageAdapter, type StorageAdapter } from './storage.js'

/** What a visitor may know. */
const PUBLIC_UPLOAD = {
  no_length: { code: 'UPLOAD_LENGTH_REQUIRED', status: 411 },
  no_file: { code: 'UPLOAD_NO_FILE', status: 400 },
  not_found: { code: 'UPLOAD_NOT_FOUND', status: 404 },
  invalid_ticket: { code: 'UPLOAD_INVALID_TICKET', status: 400 },
  wrong_type: { code: 'UPLOAD_WRONG_TYPE', status: 415 },
  wrong_size: { code: 'UPLOAD_WRONG_SIZE', status: 400 },
  too_large: { code: 'UPLOAD_TOO_LARGE', status: 413 },
  quota: { code: 'UPLOAD_QUOTA_EXCEEDED', status: 409 },
}

export type UploadErrorCode = keyof typeof PUBLIC_UPLOAD

const MESSAGES: Record<UploadErrorCode, string> = {
  no_length: 'The request does not say how long it is',
  no_file: 'The request has to hold exactly one file',
  not_found: 'Nothing was uploaded for this ticket, or it was finished before',
  invalid_ticket: 'This ticket is not valid for this user, or it is too old',
  wrong_type: 'The file is not one of the types that are accepted here',
  wrong_size: 'The file is empty, or has another size than the one that was announced',
  too_large: 'The file is too large',
  quota: 'There is no room left for this file',
}

export class UploadError extends Error {
  get publicError() { return PUBLIC_UPLOAD[this.code] }
  override readonly name = 'UploadError'

  constructor(readonly code: UploadErrorCode) {
    super(MESSAGES[code])
  }
}

/** Works across copies of this package. Use it, and not instanceof. */
export function isUploadError(error: unknown): error is UploadError {
  return error instanceof Error && error.name === 'UploadError' && Object.hasOwn(MESSAGES, (error as { code?: string }).code ?? '')
}

export interface UploadLimits {
  /** The types that you take. What counts is what the file is, not what the browser says. */
  accept: readonly DetectedImageMime[]
  maxBytes: number
  /** In bytes: what this person or team keeps already, and what they may keep. */
  quota: { used: number; limit: number }
}

export interface UploadedFile {
  key: string
  type: DetectedImageMime
  size: number
  /** In pixels. Null when the file does not say it near its start, and for AVIF and GIF. */
  width: number | null
  height: number | null
}

export interface FinishedUpload extends UploadedFile {
  /** The same for every `finish` of this ticket. With a unique column for it, two calls at the same moment save one file. */
  uploadId: string
}

interface KeepOptions<File, Rest extends unknown[] = []> {
  /** Where the file goes, such as `logos`. Its name is made up, and nobody can guess it. */
  folder: string
  /** The `Cache-Control` header that is stored with the file. */
  cacheControl?: string
  /** Saves the file in your database. When it throws, the file is deleted. */
  keep(file: File, ...rest: Rest): unknown
}

export interface StartUpload extends UploadLimits {
  /** Who uploads. Only this user can finish it. */
  userId: string
  /** `file.type` in the browser. */
  type: string
  /** `file.size` in the browser. */
  size: number
}

export interface StartedUpload {
  /** Give it to the browser. It comes back for `finish`, within a day. */
  ticket: string
  /** The browser sends the file here with PUT, within 15 minutes. */
  url: string
  headers: Record<string, string>
}

export interface FinishUpload extends KeepOptions<FinishedUpload> {
  userId: string
}

/** `keep` also gets the texts of the form that came with the file, such as a description. */
export interface ReceiveUpload extends UploadLimits, KeepOptions<UploadedFile, [fields: Record<string, string>]> {
  /**
   * How often one visitor may send a file, for a page that takes them from everybody: `limitVisitors(…)` from `@openprim/util/rate-limit`.
   * Asked before the file is read. Throws `RateLimitedError`, a 429.
   */
  visitorLimit?: VisitorLimit
}

export interface DirectUploads {
  /** Checks the limits and makes an address for this one file. */
  start(options: StartUpload): Promise<StartedUpload>
  /** Copies the file to its own place, checks the copy, and has you save it. */
  finish(ticket: string, options: FinishUpload): Promise<FinishedUpload>
}

export interface ServerUploads {
  /** Takes the file out of a request to your server, checks it, stores it, and has you save it. Reads it into memory. */
  receive(request: Request, options: ReceiveUpload): Promise<UploadedFile>
}

export interface Uploads extends DirectUploads, ServerUploads {}

const WAITING = 'uploads'
const URL_SECONDS = 15 * 60
const TICKET_MS = 24 * 60 * 60 * 1000
const MIN_SECRET = 32
/** The type stands in the first bytes, and the measures of a picture soon after. A photo can have a preview and a color profile before them. */
const TYPE_BYTES = 256
const LOOK_BYTES = 256 * 1024
/** Room for what a form has around its file: the names, the borders and some texts. */
const FORM_BYTES = 64 * 1024

const EXTENSION: Record<DetectedImageMime, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif',
}

interface Ticket { id: string; userId: string; type: DetectedImageMime; size: number; until: number }

const signedText = (body: string) => `openprim-upload.${body}`

async function writeTicket(ticket: Ticket, secret: string): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(ticket)))
  return `${body}.${await hmacSign(signedText(body), secret)}`
}

async function readTicket(text: string, userId: string, secret: string): Promise<Ticket> {
  const [body = '', signature = '', ...rest] = typeof text === 'string' ? text.split('.') : []
  if (rest.length > 0 || !await hmacVerify(signedText(body), secret, signature)) throw new UploadError('invalid_ticket')
  const ticket = JSON.parse(new TextDecoder().decode(fromBase64(body))) as Ticket
  if (ticket.userId !== userId || !(Date.now() < ticket.until)) throw new UploadError('invalid_ticket')
  return ticket
}

function assertRoom(size: number, { maxBytes, quota }: UploadLimits): void {
  if (!Number.isSafeInteger(size) || size < 1) throw new UploadError('wrong_size')
  if (!(size <= maxBytes)) throw new UploadError('too_large')
  if (!checkStorageQuota(quota.used, size, quota.limit)) throw new UploadError('quota')
}

function newKey(folder: string, type: DetectedImageMime): string {
  if (folder.split('/').some((part) => part === '' || part === '.' || part === '..') || folder.split('/')[0] === WAITING) {
    throw new TypeError(`folder has to be a path such as logos or teams/42, and ${WAITING} is taken by files that wait`)
  }
  const key = `${folder}/${crypto.randomUUID()}.${EXTENSION[type]}`
  assertExactStorageKey(key)
  return key
}

function look(start: Uint8Array): Pick<UploadedFile, 'width' | 'height'> & { type: DetectedImageMime | null } {
  const measures = parseImageDimensions(start)
  return { type: detectMimeFromMagicBytes(start.subarray(0, TYPE_BYTES)), width: measures?.width ?? null, height: measures?.height ?? null }
}

async function readStart(storage: ObjectStorageAdapter, key: string): Promise<Uint8Array> {
  if (storage.readRange) return await storage.readRange(key, 0, LOOK_BYTES) ?? new Uint8Array(0)
  const file = await storage.get(key)
  return file ? (await takeBytes(file.body, LOOK_BYTES)).bytes : new Uint8Array(0)
}

async function copyFile(storage: ObjectStorageAdapter, from: string, to: string, options: { contentType: string; cacheControl?: string }): Promise<boolean> {
  if (storage.copy) return await storage.copy(from, to, options)
  const file = await storage.get(from)
  if (!file) return false
  await storage.put(to, file.body, options)
  return true
}

function directUploads(storage: StorageAdapter, secret: string): DirectUploads {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET) throw new TypeError(`secret has to have at least ${MIN_SECRET} characters. This makes one: openssl rand -hex 32`)
  if (typeof storage.presignPut !== 'function') throw new TypeError('This store has no addresses that a browser can upload to')
  /** What is left over goes with the lifecycle rule of the bucket. */
  const clear = (key: string) => storage.delete(key).catch(() => undefined)

  return {
    async start({ userId, type, size, ...limits }) {
      if (!userId) throw new TypeError('userId is missing')
      assertRoom(size, limits)
      const accepted = limits.accept.find((each) => each === type)
      if (!accepted) throw new UploadError('wrong_type')
      const id = crypto.randomUUID()
      const { url, headers } = await storage.presignPut(`${WAITING}/${id}`, { expiresIn: URL_SECONDS, contentType: accepted, contentLength: size, createOnly: true })
      return { ticket: await writeTicket({ id, userId, type: accepted, size, until: Date.now() + TICKET_MS }, secret), url, headers }
    },

    async finish(text, { userId, folder, cacheControl, keep }) {
      const { id, type, size } = await readTicket(text, userId, secret)
      const waiting = `${WAITING}/${id}`
      const key = newKey(folder, type)
      let done = false
      try {
        // The address works until its time is over, so the file that was uploaded can still change. The copy can't.
        if (!await copyFile(storage, waiting, key, { contentType: type, cacheControl })) throw new UploadError('not_found')
        const head = await storage.head(key)
        const { type: found, width, height } = look(await readStart(storage, key))
        done = true
        if (head?.size !== size) throw new UploadError('wrong_size')
        if (found !== type) throw new UploadError('wrong_type')
        const file: FinishedUpload = { uploadId: id, key, type, size, width, height }
        await keep(file)
        return file
      } catch (error) {
        await clear(key)
        throw error
      } finally {
        // When the store did not answer, the file stays and can be finished later.
        if (done) await clear(waiting)
      }
    },
  }
}

async function readForm(bytes: Uint8Array, contentType: string): Promise<{ file: Uint8Array; fields: Record<string, string> }> {
  const files: Blob[] = []
  const fields: [string, string][] = []
  try {
    const form = await new Response(bytes as BodyInit, { headers: { 'content-type': contentType } }).formData()
    form.forEach((value, name) => {
      if (typeof value === 'string') fields.push([name, value])
      else if (value.size > 0) files.push(value) // a file field that was left empty comes as an empty file
    })
  } catch {
    throw new UploadError('no_file')
  }
  const [file] = files
  if (!file || files.length > 1) throw new UploadError('no_file')
  return { file: new Uint8Array(await file.arrayBuffer()), fields: Object.fromEntries(fields) }
}

function serverUploads(storage: ObjectStorageAdapter): ServerUploads {
  return {
    async receive(request, { folder, cacheControl, keep, visitorLimit, ...limits }) {
      await visitorLimit?.check(request, 'upload')
      const length = request.headers.get('content-length') ?? ''
      if (!/^\d{1,15}$/.test(length)) throw new UploadError('no_length')
      const contentType = request.headers.get('content-type') ?? ''
      const isForm = /^multipart\/form-data\s*;/i.test(contentType)
      // Before anything is read. The file in a form is at least this long.
      assertRoom(isForm ? Math.max(1, Number(length) - FORM_BYTES) : Number(length), limits)
      if (!request.body) throw new UploadError('no_file')
      const { bytes, more } = await takeBytes(request.body, limits.maxBytes + (isForm ? FORM_BYTES : 0))
      if (more) throw new UploadError('too_large')

      const { file: data, fields } = isForm ? await readForm(bytes, contentType) : { file: bytes, fields: {} }
      assertRoom(data.length, limits)
      // The texts go to `keep` too, and a small file leaves them no more room than a large one.
      if (bytes.length - data.length > FORM_BYTES) throw new UploadError('too_large')
      const { type, width, height } = look(data)
      if (!type || !limits.accept.includes(type)) throw new UploadError('wrong_type')
      const file: UploadedFile = { key: newKey(folder, type), type, size: data.length, width, height }
      try {
        await storage.put(file.key, data, { contentType: type, cacheControl })
        await keep(file, fields)
        return file
      } catch (error) {
        await storage.delete(file.key).catch(() => undefined)
        throw error
      }
    },
  }
}

/**
 * Takes pictures from a browser. `start` and `finish` are for a file that goes straight to your storage, and `receive` is for one that passes
 * through your server.
 *
 * `secret` signs the tickets: at least 32 characters, the same on every server. `receive` works without it, and with every store.
 */
export function createUploads(options: { storage: StorageAdapter; secret: string }): Uploads
export function createUploads(options: { storage: ObjectStorageAdapter; secret?: never }): ServerUploads
export function createUploads(options: { storage: ObjectStorageAdapter; secret?: string }): ServerUploads & Partial<DirectUploads> {
  const server = serverUploads(options.storage)
  // A secret that is there but empty is a mistake in the settings, and the check of directUploads says so.
  return 'secret' in options ? { ...server, ...directUploads(options.storage as StorageAdapter, options.secret ?? '') } : server
}
