import type { ProgramActor } from '../programs/types.js'
import { bytesToHex } from '../bytes-to-hex.js'
import { invalid } from './errors.js'
import type { FreezeProgramConversionInput, ProgramConversionCursor, ProgramConversionTarget, ProgramPurchaseFacts, ProgramPurchaseLine, ProgramRewardPolicy } from './types.js'

export const MAX_MINOR = 9_223_372_036_854_775_807n
const encoder = new TextEncoder()
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
export function text(value: unknown, field: string, max = 128): string {
  if (typeof value !== 'string' || !value.length || value.length > max || value.trim() !== value || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function identifier(value: unknown, field: string, max = 128): string {
  const result = text(value, field, max)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(result)) invalid(field)
  return result
}
export function programKey(value: unknown): string {
  const result = text(value, 'programKey', 64)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) invalid('programKey')
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function integer(value: unknown, field: string, max: number, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(field)
  return value
}
export function amount(value: unknown, field: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_MINOR) invalid(field)
  return value
}
export function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
export function flag(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field)
  return value
}
export function choice<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalid(field)
  return value as T
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
export function after(anchor: Date, seconds: number): Date { return date(new Date(anchor.getTime() + seconds * 1000), 'dateRange') }
export function visitor(value: unknown): string {
  const result = text(value, 'visitorRef', 256)
  if (!/^[A-Za-z0-9_-]{22,256}$/.test(result)) invalid('visitorRef')
  return result
}
export function policy(value: ProgramRewardPolicy): ProgramRewardPolicy {
  object(value, 'policy')
  const result: ProgramRewardPolicy = {
    programKey: programKey(value.programKey), version: identifier(value.version, 'version', 64),
    kind: choice(value.kind, ['affiliate', 'referral'], 'kind'), currency: currency(value.currency),
    attributionModel: choice(value.attributionModel, ['first-click', 'last-click'], 'attributionModel'),
    firstPurchaseOnly: flag(value.firstPurchaseOnly, 'firstPurchaseOnly'),
    maxOrdersPerBuyer: integer(value.maxOrdersPerBuyer, 'maxOrdersPerBuyer', 2_147_483_647),
    earningWindowSeconds: integer(value.earningWindowSeconds, 'earningWindowSeconds', 31_536_000),
    accountPurpose: identifier(value.accountPurpose, 'accountPurpose', 64), accountKind: choice(value.accountKind, ['cash', 'credit'], 'accountKind'),
    maturityAnchor: choice(value.maturityAnchor, ['paid', 'confirmed'], 'maturityAnchor'),
    holdSeconds: integer(value.holdSeconds, 'holdSeconds', 31_536_000, 0),
    withdrawalAnchor: choice(value.withdrawalAnchor, ['paid', 'confirmed', 'never'], 'withdrawalAnchor'),
    withdrawalDelaySeconds: integer(value.withdrawalDelaySeconds, 'withdrawalDelaySeconds', 31_536_000, 0),
  }
  if (result.kind === 'referral' && (!result.firstPurchaseOnly || result.maxOrdersPerBuyer !== 1)) invalid('referralPolicy')
  if (result.accountKind === 'credit' && result.withdrawalAnchor !== 'never') invalid('withdrawalAnchor')
  return result
}
export function freezeInput(value: FreezeProgramConversionInput): FreezeProgramConversionInput {
  object(value, 'input')
  return { checkoutId: identifier(value.checkoutId, 'checkoutId'), buyerUserId: uuid(value.buyerUserId, 'buyerUserId'),
    receiptId: value.receiptId === null ? null : uuid(value.receiptId, 'receiptId'), visitorRef: visitor(value.visitorRef), policy: policy(value.policy) }
}
export function target(value: ProgramConversionTarget): ProgramConversionTarget {
  object(value, 'target')
  return { conversionId: uuid(value.conversionId, 'conversionId'), checkoutId: identifier(value.checkoutId, 'checkoutId'), buyerUserId: uuid(value.buyerUserId, 'buyerUserId') }
}
export function actor(value: ProgramActor): ProgramActor {
  object(value, 'actor')
  return { userId: uuid(value.userId, 'actor.userId'), isAdmin: value.isAdmin === undefined ? false : flag(value.isAdmin, 'actor.isAdmin') }
}
export function cursor(value: ProgramConversionCursor | undefined): ProgramConversionCursor | undefined {
  if (value === undefined) return undefined
  object(value, 'cursor')
  return { id: uuid(value.id, 'cursor.id'), createdAt: date(value.createdAt, 'cursor.createdAt') }
}
function purchaseLine(value: ProgramPurchaseLine): ProgramPurchaseLine {
  object(value, 'line')
  const result: ProgramPurchaseLine = { lineId: identifier(value.lineId, 'lineId'),
    vendorId: value.vendorId === null ? null : text(value.vendorId, 'vendorId'),
    vendorOwnerUserId: value.vendorOwnerUserId === null ? null : uuid(value.vendorOwnerUserId, 'vendorOwnerUserId'),
    netMinor: amount(value.netMinor, 'netMinor'), refundedNetMinor: amount(value.refundedNetMinor, 'refundedNetMinor') }
  if (value.productId !== undefined) result.productId = text(value.productId, 'productId')
  if (result.vendorId !== null && result.vendorOwnerUserId === null) invalid('vendorOwnerUserId')
  if (result.refundedNetMinor > result.netMinor) invalid('refundedNetMinor')
  return result
}
export function facts(value: ProgramPurchaseFacts): ProgramPurchaseFacts {
  object(value, 'purchase')
  if (!Array.isArray(value.lines) || !value.lines.length || value.lines.length > 256) invalid('lines')
  const result: ProgramPurchaseFacts = {
    checkoutId: identifier(value.checkoutId, 'checkoutId'), buyerUserId: uuid(value.buyerUserId, 'buyerUserId'), currency: currency(value.currency),
    state: choice(value.state, ['draft', 'committed', 'paid', 'cancelled', 'unknown'], 'state'), createdAt: date(value.createdAt, 'createdAt'),
    paidAt: value.paidAt === null ? null : date(value.paidAt, 'paidAt'), paymentRef: value.paymentRef === null ? null : text(value.paymentRef, 'paymentRef', 200),
    confirmedAt: value.confirmedAt === null ? null : date(value.confirmedAt, 'confirmedAt'), confirmationRef: value.confirmationRef === null ? null : text(value.confirmationRef, 'confirmationRef', 200),
    firstPaidPurchase: value.firstPaidPurchase === null ? null : flag(value.firstPaidPurchase, 'firstPaidPurchase'),
    rewardBudgetMinor: amount(value.rewardBudgetMinor, 'rewardBudgetMinor'), lines: [],
  }
  let bytes = encoder.encode(serialize(result)).byteLength
  for (const line of value.lines) {
    const copied = purchaseLine(line)
    bytes += encoder.encode(serialize(copied)).byteLength + 1
    if (bytes > 262_144) invalid('purchaseSize')
    result.lines.push(copied)
  }
  if (new Set(result.lines.map(line => line.lineId)).size !== result.lines.length) invalid('lineId')
  amount(result.lines.reduce((sum, line) => sum + line.netMinor, 0n), 'purchaseTotal')
  if ((result.paidAt === null) !== (result.paymentRef === null) || (result.confirmedAt === null) !== (result.confirmationRef === null)) invalid('paymentEvidence')
  if ((result.state === 'paid') !== (result.paidAt !== null)) invalid('paymentEvidence')
  if (result.paidAt !== null && result.paidAt < result.createdAt) invalid('paidAt')
  if (result.confirmedAt && (!result.paidAt || result.confirmedAt < result.paidAt)) invalid('confirmedAt')
  if (result.state !== 'paid' && result.lines.some(line => line.refundedNetMinor !== 0n)) invalid('refundedNetMinor')
  return result
}
export function serialize(value: unknown): string {
  const result = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof result !== 'string') invalid('snapshot')
  return result
}
export async function hashText(value: string): Promise<string> { return bytesToHex(await crypto.subtle.digest('SHA-256', encoder.encode(value))) }
export function hash(value: unknown): Promise<string> { return hashText(serialize(value)) }
export function sourceHash(value: ProgramPurchaseFacts): Promise<string> {
  return hash({ checkoutId: value.checkoutId, buyerUserId: value.buyerUserId, currency: value.currency,
    createdAt: value.createdAt, rewardBudgetMinor: value.rewardBudgetMinor,
    lines: value.lines.map(line => ({ lineId: line.lineId, productId: line.productId ?? null, vendorId: line.vendorId,
      vendorOwnerUserId: line.vendorOwnerUserId, netMinor: line.netMinor })) })
}
