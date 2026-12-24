import { UUID_RE } from '../types.js'
import { ManualShipmentError } from './errors.js'

function requireInput(ok: boolean, field: string): void {
  if (!ok) throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', field)
}
export function record(value: unknown, field: string): Record<string, unknown> {
  requireInput(value !== null && typeof value === 'object' && !Array.isArray(value), field)
  return value as Record<string, unknown>
}
export function text(value: unknown, field: string, max: number): string {
  requireInput(typeof value === 'string' && value.length <= max && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value), field)
  return value as string
}
export function uuid(value: unknown, field: string): string {
  requireInput(typeof value === 'string' && UUID_RE.test(value), field)
  return (value as string).toLowerCase()
}
export function uuids(value: unknown, field: string, max: number): string[] {
  requireInput(Array.isArray(value) && value.length > 0 && value.length <= max, field)
  const ids = (value as unknown[]).map((id) => uuid(id, field))
  requireInput(new Set(ids).size === ids.length, field)
  return ids
}
