import { normalizeRelativeUrl } from '@openprim/util/relative-url'
import { invalid } from './errors.js'

const encoder = new TextEncoder()
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid()
  for (const key of Object.keys(value)) if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid()
  return value as Record<string, unknown>
}
export function text(value: unknown, max = 256, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && (!value.length || value.trim() !== value)) || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid()
  return value
}
export function id(value: unknown, max = 128): string {
  const result = text(value, max)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) invalid()
  return result
}
export function uuid(value: unknown): string {
  const result = text(value, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result)) invalid()
  return result.toLowerCase()
}
export function currency(value: unknown): string { const result = text(value, 3); if (!/^[A-Z]{3}$/.test(result)) invalid(); return result }
export function flag(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value }
export function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid()
  return value as T
}
export function money(value: unknown): bigint {
  let result: bigint
  if (typeof value === 'bigint') result = value
  else if (typeof value === 'number' && Number.isSafeInteger(value)) result = BigInt(value)
  else if (typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value)) result = BigInt(value)
  else return invalid()
  if (result < 0n || result > 9_223_372_036_854_775_807n) invalid()
  return result
}
export function date(value: unknown): Date {
  let result: Date
  if (value instanceof Date) result = new Date(value.getTime())
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    result = new Date(value); if (!Number.isFinite(result.getTime()) || result.toISOString() !== value) invalid()
  } else return invalid()
  if (!Number.isFinite(result.getTime()) || result.getUTCFullYear() < 1 || result.getUTCFullYear() > 9999) invalid()
  return result
}
export function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null { return value === null ? null : parse(value) }
export function array(value: unknown, limit = 100): unknown[] {
  if (!Array.isArray(value) || value.length > limit) invalid()
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) invalid()
  return value
}
export function unique<T>(items: T[], key: (item: T) => string): T[] {
  if (new Set(items.map(key)).size !== items.length) invalid()
  return items
}
/** Where the next page starts. Only the server reads it. */
export function cursor(value: unknown): string | null {
  return value === null ? null : text(value, 200)
}
export function target(value: unknown): string {
  try { return normalizeRelativeUrl(value) }
  catch { return invalid() }
}

export function copied(value: unknown): unknown {
  let bytes = 0, nodes = 0
  function charge(size: number): void { bytes += size; if (bytes > 524288) invalid() }
  function visit(item: unknown, depth: number): unknown {
    if (++nodes > 16384 || depth > 12) invalid()
    charge(32)
    if (item === null || typeof item === 'boolean') return item
    if (typeof item === 'bigint') return money(item)
    if (typeof item === 'number') { if (!Number.isFinite(item)) invalid(); return item }
    if (typeof item === 'string') { const result = text(item, 32768, true); charge(encoder.encode(JSON.stringify(result)).byteLength); return result }
    if (item instanceof Date) return date(item)
    if (Array.isArray(item)) return array(item, 256).map(part => visit(part, depth + 1))
    const entries = Object.entries(object(item)); if (entries.length > 256) invalid()
    return Object.fromEntries(entries.map(([key, part]) => {
      const name = text(key, 128); charge(encoder.encode(JSON.stringify(name)).byteLength)
      return [name, part === undefined ? undefined : visit(part, depth + 1)]
    }).filter(([, part]) => part !== undefined))
  }
  return visit(value, 0)
}
export function serialized(value: unknown): string {
  const result = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof result !== 'string') invalid()
  return result
}
