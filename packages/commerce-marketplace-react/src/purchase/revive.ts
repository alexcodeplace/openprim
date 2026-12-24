import { normalizeRelativeUrl } from '@openprim/util/relative-url'
import type { PurchaseLineView, PurchaseShipmentView, PurchaseView } from '@openprim/commerce-marketplace/purchase'
import { reviveOrder } from '@openprim/commerce-orders-react'
import type { PurchaseBrowserResponse, PurchasePaymentAction } from './types.js'
import { invalid, PurchaseBindingError } from './errors.js'
import * as v from './value.js'

function line(value: unknown): PurchaseLineView {
  const row = v.object(value)
  return { variantId: v.uuid(row.variantId), productId: v.uuid(row.productId), vendorId: v.uuid(row.vendorId),
    title: v.text(row.title, 1000), sku: v.text(row.sku, 256), quantity: v.integer(row.quantity),
    unitAmountMinor: v.amount(row.unitAmountMinor), priceMode: v.choice(row.priceMode, ['inclusive', 'exclusive'] as const), orderLineId: v.uuid(row.orderLineId) }
}
function shipment(value: unknown): PurchaseShipmentView {
  const row = v.object(value)
  return { vendorId: v.uuid(row.vendorId), shipmentId: v.uuid(row.shipmentId), serviceId: v.text(row.serviceId, 128),
    method: v.choice(row.method, ['delivery', 'pickup'] as const) }
}
function purchase(value: unknown): PurchaseView {
  const row = v.object(v.copy(value)), orderValue = v.object(row.order)
  v.array(orderValue.lines, 64, 1); v.array(orderValue.splits, 128)
  const { buyerRef, ...read } = reviveOrder(orderValue)
  if (!buyerRef) return invalid()
  const order = { ...read, buyerRef }
  const result: PurchaseView = { id: v.uuid(row.id), orderId: v.uuid(row.orderId), buyerUserId: v.uuid(row.buyerUserId),
    market: v.text(row.market, 128), marketVersion: v.text(row.marketVersion, 128),
    state: v.choice(row.state, ['ready', 'committed', 'unknown', 'paid', 'cancelled'] as const), currency: v.text(row.currency, 3),
    totalMinor: v.amount(row.totalMinor), creditMinor: v.amount(row.creditMinor), externalMinor: v.amount(row.externalMinor),
    createdAt: v.date(row.createdAt), expiresAt: v.date(row.expiresAt), paidAt: row.paidAt === null ? null : v.date(row.paidAt),
    providerRef: row.providerRef === null ? null : v.text(row.providerRef, 200), order,
    lines: v.array(row.lines, 64, 1).map(line), shipments: v.array(row.shipments, 64).map(shipment) }
  if (!/^[A-Z]{3}$/.test(result.currency) || result.orderId !== order.id || !('userId' in buyerRef)
    || buyerRef.userId !== result.buyerUserId || order.currency !== result.currency
    || order.total !== result.totalMinor || result.creditMinor + result.externalMinor !== result.totalMinor
    || result.expiresAt < result.createdAt || (result.paidAt !== null && result.paidAt < result.createdAt)) invalid()
  for (const money of [order.subtotal, order.shipping, order.tax, order.discount, order.total]) v.amount(money)
  if (order.subtotal + order.shipping + order.tax - order.discount !== order.total
    || order.lines.reduce((sum, item) => sum + v.amount(item.lineTotal), 0n) !== order.subtotal
    || (order.splits.length > 0 && order.splits.reduce((sum, item) => sum + v.amount(item.amount), 0n) !== order.total)
    || result.lines.length !== order.lines.length || new Set(order.lines.map(item => item.id)).size !== order.lines.length
    || new Set(order.splits.map(item => item.id)).size !== order.splits.length
    || new Set(result.lines.map(item => item.variantId)).size !== result.lines.length
    || new Set(result.lines.map(item => item.orderLineId)).size !== result.lines.length) invalid()
  for (const original of order.lines) {
    v.uuid(original.id); v.uuid(original.variantId); v.amount(original.unitPrice); v.integer(original.qty)
    if (original.orderId !== order.id || original.unitPrice * BigInt(original.qty) !== original.lineTotal) invalid()
  }
  for (const split of order.splits) { v.uuid(split.id); if (split.orderId !== order.id) invalid() }
  for (const visible of result.lines) {
    const original = order.lines.find(item => item.id === visible.orderLineId)
    if (!original || original.variantId !== visible.variantId || original.vendorId !== visible.vendorId || original.qty !== visible.quantity) invalid()
  }
  const vendors = new Set(result.lines.map(item => item.vendorId))
  if (new Set(result.shipments.map(item => item.shipmentId)).size !== result.shipments.length
    || new Set(result.shipments.map(item => item.vendorId)).size !== result.shipments.length
    || result.shipments.some(item => !vendors.has(item.vendorId))) invalid()
  if (result.state === 'paid') {
    if (!['paid', 'fulfilled', 'completed', 'unfulfillable', 'partially_refunded', 'refunded'].includes(order.status)
      || result.paidAt === null || (result.externalMinor > 0n && result.providerRef === null)
      || (result.externalMinor === 0n && result.providerRef !== null) || result.shipments.length !== vendors.size) invalid()
  } else {
    if (result.paidAt !== null || result.shipments.length !== 0) invalid()
    if (result.state === 'ready' && (order.status !== 'pending' || result.providerRef !== null)) invalid()
    if ((result.state === 'committed' || result.state === 'unknown') && order.status !== 'charging') invalid()
    if (result.state === 'cancelled' && order.status !== 'failed') invalid()
  }
  return result
}
export function revivePurchaseView(value: unknown): PurchaseView {
  try { return purchase(value) }
  catch { throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_WIRE') }
}
function payment(value: unknown): PurchasePaymentAction {
  const row = v.object(value)
  if (row.kind === 'redirect') {
    const raw = v.text(row.url, 4096)
    if (raw.startsWith('/')) return { kind: 'redirect', url: normalizeRelativeUrl(raw) }
    const url = new URL(raw)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) invalid()
    return { kind: 'redirect', url: raw }
  }
  if (row.kind === 'client_secret') return { kind: 'client_secret', provider: v.text(row.provider, 64), clientSecret: v.text(row.clientSecret, 4096) }
  return invalid()
}
export function revivePurchaseResponse(value: unknown): PurchaseBrowserResponse {
  try {
    const row = v.object(value), source = revivePurchaseView(row.purchase)
    const action = row.paymentAction === null ? null : payment(row.paymentAction)
    if (action !== null && (source.externalMinor === 0n || (source.state !== 'committed' && source.state !== 'unknown'))) invalid()
    return { purchase: source, paymentAction: action }
  } catch { throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_WIRE') }
}
