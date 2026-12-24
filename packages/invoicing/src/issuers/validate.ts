import { readCursor } from '../cursor.js'
import { invalid } from './errors.js'
import type { ConnectInvoiceIssuerInput, InvoiceIssuerKeyring, InvoiceIssuerScope } from './types.js'

const encoder = new TextEncoder()
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])
export const MAX_ENVELOPE_BYTES = 65_536
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(field)
}
export function text(value: unknown, field: string, maximum = 200): string {
  if (typeof value !== 'string' || !value.length || value.length > maximum || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function id(value: unknown, field: string, maximum = 128): string {
  const result = text(value, field, maximum)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(result)) invalid(field)
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function provider(value: unknown): string {
  const result = text(value, 'provider', 64)
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(result)) invalid('provider')
  return result
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  return value === undefined || value === null ? undefined : readCursor(value) ?? invalid('cursor')
}
export function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid('active')
  return value
}
export function limit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 100) invalid('limit')
  return value
}
export function scope(value: InvoiceIssuerScope): InvoiceIssuerScope {
  object(value, 'scope')
  return { ownerRef: text(value.ownerRef, 'ownerRef') }
}
export function credentials(value: unknown): Record<string, string> {
  object(value, 'credentials')
  const keys = Object.keys(value).sort()
  if (keys.length < 1 || keys.length > 32) invalid('credentials')
  const result: Record<string, string> = {}
  let bytes = 2
  for (const key of keys) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(key) || forbiddenKeys.has(key)) invalid('credentials')
    const secret = value[key]
    if (typeof secret !== 'string' || !secret.length || secret.length > 4096 || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(secret)) invalid('credentials')
    bytes += encoder.encode(JSON.stringify(key) + ':' + JSON.stringify(secret)).byteLength + (Object.keys(result).length ? 1 : 0)
    if (bytes > 32_768) invalid('credentials')
    result[key] = secret
  }
  return result
}
export function codes(value: unknown, field: 'currencies' | 'languages'): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 32) invalid(field)
  const result = Array.from(value, entry => {
    const item = text(entry, field, field === 'currencies' ? 3 : 35)
    if (!(field === 'currencies' ? /^[A-Z]{3}$/ : /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/).test(item)) invalid(field)
    return item
  })
  if (new Set(result).size !== result.length) invalid(field)
  return result.sort()
}
export function input(value: ConnectInvoiceIssuerInput): ConnectInvoiceIssuerInput {
  object(value, 'input')
  return { operationId: id(value.operationId, 'operationId'), provider: provider(value.provider),
    credentials: credentials(value.credentials), currencies: codes(value.currencies, 'currencies'), languages: codes(value.languages, 'languages') }
}
export function keyring(value: InvoiceIssuerKeyring): InvoiceIssuerKeyring {
  object(value, 'keyring'); object(value.keys, 'keyring.keys')
  const activeKeyId = id(value.activeKeyId, 'keyring.activeKeyId', 64), entries = Object.entries(value.keys)
  if (entries.length < 1 || entries.length > 32) invalid('keyring.keys')
  const keys: Record<string, string> = {}
  for (const [name, value] of entries) {
    id(name, 'keyring.keyId', 64)
    if (forbiddenKeys.has(name) || typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) invalid('keyring.keys')
    let decoded: string
    try { decoded = atob(value) } catch { return invalid('keyring.keys') }
    if (decoded.length !== 32 || btoa(decoded) !== value) invalid('keyring.keys')
    keys[name] = value
  }
  if (!Object.hasOwn(keys, activeKeyId)) invalid('keyring.activeKeyId')
  return { activeKeyId, keys }
}
export function envelopeText(value: unknown): string {
  const serialized = JSON.stringify(value)
  if (typeof serialized !== 'string' || encoder.encode(serialized).byteLength > MAX_ENVELOPE_BYTES) invalid('envelope')
  return serialized
}
