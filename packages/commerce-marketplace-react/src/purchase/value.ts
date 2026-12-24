import { invalid } from './errors.js'

const encoder = new TextEncoder()

export const MAX_MINOR = 9_223_372_036_854_775_807n
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid()
  const result = value as Record<string, unknown>
  for (const key of ['__proto__', 'prototype', 'constructor']) if (Object.hasOwn(result, key)) invalid()
  return result
}
export function text(value: unknown, maximum = 256, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.length) || value.length > maximum || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid()
  return value
}
export function uuid(value: unknown): string {
  const result = text(value, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)) invalid()
  return result.toLowerCase()
}
export function amount(value: unknown): bigint {
  let result: bigint
  if (typeof value === 'bigint') result = value
  else if (typeof value === 'number' && Number.isSafeInteger(value)) result = BigInt(value)
  else if (typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value)) result = BigInt(value)
  else return invalid()
  if (result < 0n || result > MAX_MINOR) invalid()
  return result
}
export function integer(value: unknown, maximum = 2147483647): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > maximum) invalid()
  return value
}
export function date(value: unknown): Date {
  if (!(value instanceof Date) && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))) invalid()
  const result = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (!Number.isFinite(result.getTime()) || result.getUTCFullYear() < 1 || result.getUTCFullYear() > 9999
    || (typeof value === 'string' && result.toISOString() !== value)) invalid()
  return result
}
export function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.some(item => item === value)) invalid()
  return value as T
}
export function array(value: unknown, maximum: number, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) invalid()
  const result = Array.from(value)
  if (result.some(item => item === undefined)) invalid()
  return result
}
/** Bounded copy prevents caller mutation and keeps the existing order reviver off caller-owned objects. */
export function copy(value: unknown): unknown {
  let nodes = 0, bytes = 0
  function charge(length: number): void { bytes += length; if (bytes > 262144) invalid() }
  function encoded(value: string, maximum: number, empty = false): string {
    const result = text(value, maximum, empty)
    charge(encoder.encode(JSON.stringify(result)).byteLength)
    return result
  }
  function visit(item: unknown, depth: number): unknown {
    if (++nodes > 8192 || depth > 10) invalid()
    charge(32)
    if (item === null || typeof item === 'boolean') return item
    if (typeof item === 'bigint') return amount(item)
    if (typeof item === 'number') { if (!Number.isFinite(item)) invalid(); return item }
    if (typeof item === 'string') return encoded(item, 32768, true)
    if (item instanceof Date) return date(item)
    if (Array.isArray(item)) return array(item, 512).map(part => visit(part, depth + 1))
    const entries = Object.entries(object(item))
    if (entries.length > 256) invalid()
    return Object.fromEntries(entries.map(([key, value]) => {
      const copiedKey = encoded(key, 128)
      return [copiedKey, value === undefined ? undefined : visit(value, depth + 1)]
    }).filter(([, value]) => value !== undefined))
  }
  return visit(value, 0)
}
