import { isTransactionCapabilityError } from '@openprim/db'
import { toBase64 } from '@openprim/util/crypto'
import { assertExactStorageKey, StorageError, isStorageError, type PutOptions, type StorageBody, type StorageObjectHead } from '../storage.js'

export const MAX_OBJECT_BYTES = 16 * 1024 * 1024
const encoder = new TextEncoder()
const messages = ['STORAGE_INVALID_KEY', 'STORAGE_INVALID_OPTIONS', 'STORAGE_INVALID_BODY', 'STORAGE_CAPACITY', 'STORAGE_INTEGRITY', 'STORAGE_BACKEND'] as const
export function invalid(message: typeof messages[number] = 'STORAGE_INVALID_OPTIONS'): never {
  throw new StorageError(message === 'STORAGE_INVALID_KEY' ? 'invalid_key' : 'backend', message)
}
export async function safely<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() }
  catch (error) {
    if (isTransactionCapabilityError(error)) throw error
    if (isStorageError(error) && messages.some(message => message === error.message)) {
      throw new StorageError(error.message === 'STORAGE_INVALID_KEY' ? 'invalid_key' : 'backend', error.message)
    }
    throw new StorageError('backend', 'STORAGE_BACKEND')
  }
}
export function object(value: unknown, maximum: number): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid()
  const keys = Reflect.ownKeys(value)
  if (keys.length > maximum) invalid()
  for (const key of keys) {
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) invalid()
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) invalid()
  }
  return value as Record<string, unknown>
}
export function text(value: unknown, maximum: number, empty = false): string {
  if (typeof value !== 'string' || value.length > maximum || (!empty && !value.length) || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid()
  return value
}
export function key(value: unknown): string {
  try {
    const result = text(value, 512)
    if (encoder.encode(result).byteLength > 2048) invalid()
    assertExactStorageKey(result)
    return result
  } catch { return invalid('STORAGE_INVALID_KEY') }
}
export function integer(value: unknown, maximum: number, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid()
  return value
}
export function metadata(value: unknown): Record<string, string> {
  const entries = Object.entries(object(value, 32)).map(([name, item]) => [text(name, 64), text(item, 1024, true)] as const)
  const result = Object.fromEntries(entries)
  if (encoder.encode(JSON.stringify(result)).byteLength > 8192) invalid()
  return result
}
export function putOptions(value: unknown): PutOptions {
  if (value === undefined) return {}
  const row = object(value, 3)
  if (Object.keys(row).some(key => !['contentType','cacheControl','customMetadata'].includes(key))) invalid()
  return { ...(row.contentType === undefined ? {} : { contentType: text(row.contentType, 256) }),
    ...(row.cacheControl === undefined ? {} : { cacheControl: text(row.cacheControl, 512) }),
    ...(row.customMetadata === undefined ? {} : { customMetadata: metadata(row.customMetadata) }) }
}
/** Bounded byte collection, including view offsets. Caller-owned bytes are copied before yielding. */
export async function body(value: StorageBody, limit: number): Promise<Uint8Array> {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const size = value.byteLength
    if (size > limit) invalid('STORAGE_CAPACITY')
    return value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : new Uint8Array(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  }
  const stream = value instanceof Blob ? (value.size > limit ? invalid('STORAGE_CAPACITY') : value.stream()) : value
  if (!(stream instanceof ReadableStream)) invalid('STORAGE_INVALID_BODY')
  const reader = stream.getReader(), collected = new Uint8Array(limit)
  let size = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      if (!(result.value instanceof Uint8Array) || result.value.byteLength === 0) invalid('STORAGE_INVALID_BODY')
      if (result.value.byteLength > limit - size) invalid('STORAGE_CAPACITY')
      collected.set(result.value, size); size += result.value.byteLength
    }
    return collected.slice(0, size)
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    if (isStorageError(error)) throw error
    return invalid('STORAGE_INVALID_BODY')
  } finally { reader.releaseLock() }
}
export function base64(value: Uint8Array): string {
  if (!(value instanceof Uint8Array) || value.byteLength > MAX_OBJECT_BYTES) invalid('STORAGE_CAPACITY')
  return toBase64(value)
}
export function binary(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    if (value.byteLength > MAX_OBJECT_BYTES) invalid('STORAGE_INTEGRITY')
    return new Uint8Array(value)
  }
  if (typeof value !== 'string' || value.length > MAX_OBJECT_BYTES * 2 + 2 || !/^\\x(?:[0-9a-f]{2})*$/i.test(value)) invalid('STORAGE_INTEGRITY')
  const bytes = new Uint8Array((value.length - 2) / 2)
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(value.slice(index * 2 + 2, index * 2 + 4), 16)
  return bytes
}
export function head(row: { key: string; size: number; etag: string; contentType: string | null; customMetadata: Record<string,string>; uploadedAt: Date }): StorageObjectHead {
  const id = key(row.key), size = integer(row.size, MAX_OBJECT_BYTES), etag = text(row.etag, 64)
  if (!/^[a-f0-9]{64}$/.test(etag) || !(row.uploadedAt instanceof Date) || !Number.isSafeInteger(row.uploadedAt.getTime()) || row.uploadedAt.getUTCFullYear() < 1) invalid('STORAGE_INTEGRITY')
  return { key: id, size, etag, ...(row.contentType === null ? {} : { contentType: text(row.contentType, 256) }),
    customMetadata: metadata(row.customMetadata), uploadedAt: row.uploadedAt.getTime() }
}
