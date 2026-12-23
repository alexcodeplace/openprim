import { copyNewOrder, text } from './copy-new-order.js'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import {
  OrderChargeConflictError,
  OrderIdempotencyConflictError,
  OrderIntegrityError,
  OrderValidationError,
} from './errors.js'
import { assertOrderIntegrity } from './integrity.js'
import { assembleOrder, loadOrderChildren, mapLineRow } from './order-assembly.js'
import { completeOrder, type OrderInput } from './order-input.js'
import { order, orderLine, vendorSplit, type OrdersSchema } from './schema.js'
import {
  assertPositiveInt,
  assertUuid,
  type BuyerRef,
  type NewOrder,
  type StoredOrder,
  type VendorSplit,
} from './types.js'

function parseBuyerRef(ref: BuyerRef): { buyerUserId: string | null; buyerGuestEmail: string | null } {
  const hasUser = 'userId' in ref && ref.userId !== undefined && ref.userId !== ''
  const hasGuest = 'guestEmail' in ref && ref.guestEmail !== undefined && ref.guestEmail !== ''

  if (hasUser && hasGuest) {
    throw new OrderValidationError('buyerRef')
  }
  if (!hasUser && !hasGuest) {
    throw new OrderValidationError('buyerRef')
  }

  if (hasUser) {
    assertUuid(ref.userId, 'userId')
    return { buyerUserId: ref.userId, buyerGuestEmail: null }
  }

  return { buyerUserId: null, buyerGuestEmail: (ref as { guestEmail: string }).guestEmail }
}

function assertSingleCurrency(orderCurrency: string, lines: NewOrder['lines']): void {
  for (const line of lines) {
    if (line.currency !== orderCurrency) {
      throw new OrderValidationError('currency')
    }
  }
}

function assertLineTotals(lines: NewOrder['lines'], rounded: ReadonlySet<number>): void {
  for (const [index, line] of lines.entries()) {
    assertUuid(line.variantId, 'variantId')
    assertPositiveInt(line.qty, 'qty')
    const off = line.lineTotal - line.unitPrice * BigInt(line.qty)
    // Tax that is rounded once for the whole line leaves a net total that the pieces need not divide.
    const pieces = line.taxMinor === undefined && !rounded.has(index) ? 1n : BigInt(line.qty)
    if (off >= pieces || -off >= pieces) {
      throw new OrderIntegrityError('lines')
    }
  }
}

function assertIdempotencyKey(idempotencyKey: string): void {
  if (idempotencyKey.length === 0) {
    throw new OrderValidationError('idempotencyKey')
  }
}

function bigintToDecimal(value: bigint): string {
  return value.toString()
}

/**
 * The names of products, the evidence and the tax reference are left out, because a retry may bring new ones for the same order.
 * Amounts per line count when they are there.
 */
function computeRequestHash(input: Omit<NewOrder, 'idempotencyKey'>, amounts: boolean, chargeRef: string | null): string {
  const amount = (name: string, value: bigint | undefined) => !amounts || value === undefined ? {} : { [name]: bigintToDecimal(value) }
  const payload = {
    buyerRef: input.buyerRef,
    currency: input.currency,
    priceMode: input.priceMode,
    subtotal: bigintToDecimal(input.subtotal),
    tax: bigintToDecimal(input.tax),
    discount: bigintToDecimal(input.discount),
    total: bigintToDecimal(input.total),
    lines: input.lines.map((line) => ({
      variantId: line.variantId,
      kind: line.kind,
      qty: line.qty,
      unitPrice: bigintToDecimal(line.unitPrice),
      lineTotal: bigintToDecimal(line.lineTotal),
      currency: line.currency,
      vendorId: line.vendorId ?? null,
      ...amount('paidMinor', line.paidMinor),
      ...amount('taxMinor', line.taxMinor),
    })),
    splits: input.splits.map((split) => ({
      vendorId: split.vendorId,
      amount: bigintToDecimal(split.amount),
      funder: split.funder,
    })),
    ...amount('shippingTaxMinor', input.shippingTaxMinor),
    ...(chargeRef === null ? {} : { chargeRef }),
  }
  return JSON.stringify(input.shipping === undefined || input.shipping === 0n
    ? payload : { ...payload, shipping: bigintToDecimal(input.shipping) })
}

/** One payment pays for one order. Two calls with the same payment wait for each other here. */
async function assertPaysOnce<S extends OrdersSchema>(tx: PostgresTransaction<S>, chargeRef: string, idempotencyKey: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order-charge:${chargeRef}`}, 0))`)
  const [other] = await tx.select({ id: order.id }).from(order).where(and(eq(order.chargeRef, chargeRef), ne(order.idempotencyKey, idempotencyKey))).limit(1)
  if (other) throw new OrderChargeConflictError({ orderId: other.id, existingChargeRef: chargeRef, attemptedChargeRef: chargeRef })
}

/**
 * Saves an order with its lines, once per `idempotencyKey`. It works out the sums you leave out, and throws `OrderIntegrityError` when
 * the ones you give don't add up to `total`. It doesn't ask the provider about `paid.chargeRef`, and throws `OrderChargeConflictError`
 * when another order has that payment.
 */
export async function createOrder<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  inputValue: OrderInput,
  options: { onConflict?: 'return-existing' | 'reject' } = {},
): Promise<StoredOrder> {
  if (!options || typeof options !== 'object' || (options.onConflict !== undefined
    && options.onConflict !== 'return-existing' && options.onConflict !== 'reject')) {
    throw new OrderValidationError('onConflict')
  }
  const onConflict = options.onConflict
  const { order: complete, rounded } = completeOrder(inputValue)
  const input = copyNewOrder(complete)
  const chargeRef = inputValue.paid ? text(inputValue.paid.chargeRef, 'chargeRef') : null
  assertIdempotencyKey(input.idempotencyKey)
  const buyer = parseBuyerRef(input.buyerRef)
  assertSingleCurrency(input.currency, input.lines)
  assertLineTotals(input.lines, rounded)
  assertOrderIntegrity(input)

  const requestHash = computeRequestHash(input, true, chargeRef)
  const now = new Date()
  if (chargeRef !== null) await assertPaysOnce(tx, chargeRef, input.idempotencyKey)

  const [created] = await tx
    .insert(order)
    .values({
      buyerUserId: buyer.buyerUserId,
      buyerGuestEmail: buyer.buyerGuestEmail,
      status: chargeRef === null ? 'pending' : 'paid',
      chargeRef,
      paidAt: chargeRef === null ? null : now,
      currency: input.currency,
      priceMode: input.priceMode,
      subtotal: input.subtotal,
      shipping: input.shipping ?? 0n,
      tax: input.tax,
      discount: input.discount,
      total: input.total,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      shippingTaxMinor: input.shippingTaxMinor ?? null,
      shippingTaxEvidence: input.shippingTaxEvidence ?? null,
      taxRef: input.taxRef ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: order.idempotencyKey })
    .returning()

  if (created) {
    const orderId = created.id

    const insertedLines =
      input.lines.length > 0
        ? await tx
            .insert(orderLine)
            .values(
              input.lines.map((line) => ({
                orderId,
                variantId: line.variantId,
                kind: line.kind,
                qty: line.qty,
                unitPrice: line.unitPrice,
                lineTotal: line.lineTotal,
                vendorId: line.vendorId ?? null,
                title: line.title ?? null,
                paidMinor: line.paidMinor ?? null,
                taxMinor: line.taxMinor ?? null,
                taxEvidence: line.taxEvidence ?? null,
                createdAt: now,
              })),
            )
            .returning()
        : []

    const insertedSplits =
      input.splits.length > 0
        ? await tx
            .insert(vendorSplit)
            .values(
              input.splits.map((split) => ({
                orderId,
                vendorId: split.vendorId,
                amount: split.amount,
                funder: split.funder,
                createdAt: now,
              })),
            )
            .returning()
        : []

    const splits: VendorSplit[] = insertedSplits.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      vendorId: row.vendorId ?? null,
      amount: row.amount,
      funder: row.funder,
    }))

    return assembleOrder(created, insertedLines.map(mapLineRow), splits, {})
  }

  if (onConflict === 'reject') {
    throw new OrderIdempotencyConflictError({ idempotencyKey: input.idempotencyKey })
  }

  const [existing] = await tx
    .select()
    .from(order)
    .where(eq(order.idempotencyKey, input.idempotencyKey))

  if (!existing) {
    throw new OrderValidationError('idempotencyKey')
  }

  // An order that was saved before lines had amounts is the same request when everything else is.
  if (existing.requestHash !== requestHash && existing.requestHash !== computeRequestHash(input, false, chargeRef)) {
    throw new OrderIdempotencyConflictError({ idempotencyKey: input.idempotencyKey })
  }

  const { lines, splits, steps } = await loadOrderChildren(tx, existing.id)
  return assembleOrder(existing, lines, splits, steps)
}
