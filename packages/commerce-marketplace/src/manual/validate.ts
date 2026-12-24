import type { Address } from '@openprim/commerce-fulfillment'
import { type Actor, can, system } from '@openprim/util/actor'
import { ManualShipmentError } from './errors.js'
import type { CreateManualShipmentInput, ManualShipmentCommand, ShipmentRequester } from './types.js'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID = /^[A-Za-z0-9_-]{1,128}$/
export const PROOF = /^[A-Za-z0-9_-]{43}$/
const CONTROL = /[\x00-\x1f\x7f]/
export function requireInput(ok: boolean, field: string): void {
  if (!ok) throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', field)
}
export function record(value: unknown, field: string): Record<string, unknown> {
  requireInput(value !== null && typeof value === 'object' && !Array.isArray(value), field)
  return value as Record<string, unknown>
}
export function text(value: unknown, field: string, max: number, allowEmpty = false): string {
  requireInput(typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0) && !CONTROL.test(value), field)
  return value as string
}
export function uuid(value: unknown, field: string): string {
  requireInput(typeof value === 'string' && UUID.test(value), field)
  return (value as string).toLowerCase()
}
export function uuids(value: unknown, field: string, max: number): string[] {
  requireInput(Array.isArray(value) && value.length > 0 && value.length <= max, field)
  const ids = (value as unknown[]).map(id => uuid(id, field))
  requireInput(new Set(ids).size === ids.length, field)
  return ids
}
export function operation(value: unknown): string {
  requireInput(typeof value === 'string' && ID.test(value), 'operationId')
  return value as string
}
export interface ActorSnapshot { userId?: string; vendorId?: string; isAdmin: boolean; guestEmail?: string }
export function snapshotActor(actor: ShipmentRequester): ActorSnapshot {
  const source = record(actor, 'actor')
  if ('guestEmail' in source) {
    requireInput(source.userId === undefined && source.vendorId === undefined && source.capabilities === undefined, 'actor')
    const email = text(source.guestEmail, 'actor', 320).trim().toLowerCase()
    requireInput(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'actor')
    return { guestEmail: email, isAdmin: false }
  }
  requireInput(Array.isArray(source.capabilities), 'actor')
  const result: ActorSnapshot = { isAdmin: can(actor as Actor, 'orders.manage') }
  // Its key is saved with each step of a parcel, and the system has no ID there.
  if (!result.isAdmin || source.userId !== system.userId) result.userId = text(source.userId, 'actor', 200)
  if (source.vendorId !== undefined) result.vendorId = uuid(source.vendorId, 'actor')
  return result
}
export function actorKey(actor: ActorSnapshot): string {
  return JSON.stringify([actor.userId ?? null, actor.vendorId ?? null, actor.guestEmail ?? null, actor.isAdmin])
}
function address(value: unknown): Address {
  const source = record(value, 'address')
  const out: Address = {
    line1: text(source.line1, 'address.line1', 500),
    city: text(source.city, 'address.city', 200),
    postalCode: text(source.postalCode, 'address.postalCode', 32, true),
    country: text(source.country, 'address.country', 2),
  }
  requireInput(/^[A-Z]{2}$/.test(out.country), 'address.country')
  for (const field of ['name', 'line2', 'region'] as const) {
    if (source[field] !== undefined) out[field] = text(source[field], `address.${field}`, 500)
  }
  if (source.lat !== undefined || source.lon !== undefined) {
    requireInput(typeof source.lat === 'number' && Number.isFinite(source.lat) && Math.abs(source.lat) <= 90, 'address.lat')
    requireInput(typeof source.lon === 'number' && Number.isFinite(source.lon) && Math.abs(source.lon) <= 180, 'address.lon')
    out.lat = source.lat as number; out.lon = source.lon as number
  }
  return out
}
export function snapshotCreate(input: CreateManualShipmentInput): CreateManualShipmentInput {
  const source = record(input, 'input')
  const orderId = uuid(source.orderId, 'orderId'), operationId = operation(source.operationId)
  requireInput(source.method === 'delivery' || source.method === 'pickup', 'method')
  const lineIds = uuids(source.lineIds, 'lineIds', 128).sort()
  const result: CreateManualShipmentInput = { orderId, operationId, lineIds, method: source.method as 'delivery' | 'pickup', address: address(source.address) }
  if (result.method === 'pickup') {
    result.pickupLocationId = operation(source.pickupLocationId)
  } else requireInput(source.pickupLocationId === undefined, 'pickupLocationId')
  return result
}
export function snapshotCommand(input: ManualShipmentCommand): ManualShipmentCommand {
  const value = record(input, 'command')
  switch (value.kind) {
    case 'dispatch': {
      const command: Extract<ManualShipmentCommand, {kind:'dispatch'}> = { kind: 'dispatch' }
      if (value.trackingNumber !== undefined) command.trackingNumber = text(value.trackingNumber, 'trackingNumber', 256)
      if (value.carrierName !== undefined) command.carrierName = text(value.carrierName, 'carrierName', 128)
      return command
    }
    case 'delivery-reported': case 'delivery-failed': case 'pickup-ready': case 'confirm-receipt': case 'cancel':
      return { kind: value.kind }
    case 'pickup-collected':
      // Format/verification use one uniform refusal after ownership and command-role checks.
      return { kind: 'pickup-collected', token: typeof value.token === 'string' && value.token.length <= 128 ? value.token : '' }
    default: throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'command')
  }
}
