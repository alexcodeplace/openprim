import { and, eq, isNull } from 'drizzle-orm'
import {
  claimForCharge,
  createOrder,
  order as orderTable,
  isOrderIdempotencyConflictError,
  getOrderById,
  isOrderNotChargeableError as isOrdersNotChargeableError,
  markPaid,
  type Order,
  type OrdersSchema,
} from '@openprim/commerce-orders'
import { checkPromo, redeemPromo, type PromoRejectReason, type PromotionsSchema } from '@openprim/commerce-promotions'
import { settleCharge, type ChargeResult } from '@openprim/billing'
import type { Querier, PostgresTransaction } from '@openprim/db'
import { dbLedger } from '@openprim/ledger'
import { system } from '@openprim/util/actor'
import { buildChargeKey } from './charge-key.js'
import {
  CheckoutValidationError,
  CheckoutRequestConflictError,
  CheckoutReplayUnavailableError,
  OrderNotChargeableError,
  PaymentFailedError,
} from './errors.js'
import { checkoutRequest, checkoutSession } from './schema.js'
import { onePerCart, orderOfEmptyCart } from './one-per-cart.js'
import { priceCheckout } from './price.js'
import { useOf } from './promo-code.js'
import { checkoutRequestHash, copyCheckoutInput, type CopiedCheckoutInput } from './request.js'
import { settleCheckout } from './settle.js'
import type { CheckoutDeps, CheckoutInput } from './types.js'

type Phase1Action = 'charge' | 'resume' | 'paid'

function isChargeIntentPendingError(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { code?: unknown }).code === 'CHARGE_INTENT_PENDING'
  )
}

function assertBuyerOwnsOrder(order: Order, buyerUserId: string): void {
  if (!('userId' in order.buyerRef) || order.buyerRef.userId !== buyerUserId) {
    throw new OrderNotChargeableError(order.id)
  }
}

async function resolvePhase1Action(
  tx: PostgresTransaction<OrdersSchema>,
  order: Order,
  buyerUserId: string,
): Promise<{ action: Phase1Action; order: Order }> {
  let current = order

  while (true) {
    assertBuyerOwnsOrder(current, buyerUserId)

    switch (current.status) {
      case 'pending': {
        try {
          const claimed = await claimForCharge(tx, current.id)
          return { action: 'charge', order: claimed }
        } catch (e) {
          if (!isOrdersNotChargeableError(e)) {
            throw e
          }
          const reloaded = await getOrderById(tx, system, current.id)
          if (!reloaded) {
            throw new OrderNotChargeableError(current.id)
          }
          current = reloaded
          continue
        }
      }
      case 'charging':
        return { action: 'resume', order: current }
      case 'paid':
      case 'fulfilled':
      case 'completed':
      case 'partially_refunded':
      case 'refunded':
      case 'unfulfillable':
        return { action: 'paid', order: current }
      default:
        throw new OrderNotChargeableError(current.id)
    }
  }
}

async function upsertCheckoutSession(
  db: Querier<OrdersSchema>,
  orderId: string,
  clientSecret: string,
): Promise<void> {
  const now = new Date()
  await db
    .insert(checkoutSession)
    .values({
      orderId,
      clientSecret,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: checkoutSession.orderId,
      set: {
        clientSecret,
        updatedAt: now,
      },
    })
}

async function readCheckoutSession(
  db: Querier<OrdersSchema>,
  orderId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select()
    .from(checkoutSession)
    .where(eq(checkoutSession.orderId, orderId))
  return row?.clientSecret
}

/**
 * Makes the order for a cart and starts its payment. The server works out everything that it costs: the catalog has the prices,
 * `shipping` in your settings the shipping, and the promo code is used up together with the order. An order that costs nothing is paid
 * and delivered at once.
 */
export async function startCheckout<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  input: CheckoutInput,
): Promise<{ orderId: string; clientSecret?: string }> {
  const { free, ...started } = await startCheckoutWith(deps, input)
  // No payment will come and deliver it. The same request again delivers what is still missing.
  if (free) await settleCheckout(deps, started.orderId, '')
  return started
}

const totalChanged = ({ total }: { total: bigint }) => new CheckoutValidationError('TOTAL_CHANGED', undefined, undefined, total)

/**
 * `onOrder` runs in the transaction that makes the order, or finds the one that an earlier call made. `free` is an order that is paid,
 * because it costs nothing, and may still have to be delivered.
 */
export async function startCheckoutWith<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  rawInput: CheckoutInput,
  onOrder?: (tx: PostgresTransaction<OrdersSchema>, orderId: string, isNew: boolean) => Promise<void>,
): Promise<{ orderId: string; clientSecret?: string; free?: true }> {
  let input: CopiedCheckoutInput
  try {
    input = copyCheckoutInput(rawInput)
  } catch (error) {
    const orderId = await orderOfEmptyCart(deps, rawInput, error)
    if (orderId === null) throw error
    return { orderId }
  }
  const cartId = rawInput.cart.id
  const lines = input.cart.lines.map(({ variantId, qty }, index) => ({ lineId: rawInput.cart.lines[index]!.lineId, variantId, qty }))
  const requestHash = await checkoutRequestHash(input)
  const cartOf = deps.onePerCart && onePerCart(deps, deps.onePerCart, {
    buyerUserId: input.buyerRef.userId, cartId, idempotencyKey: input.idempotencyKey, requestHash, lines,
  })
  const makeOrder = () => deps.db.transaction(async tx => {
    const ordersTx = tx as unknown as PostgresTransaction<OrdersSchema>
    const promoTx = tx as unknown as PostgresTransaction<PromotionsSchema>
    // From an earlier try that had to wait for the first order of the cart, which has ended since.
    if (cartOf) {
      await tx.delete(checkoutRequest).where(and(
        eq(checkoutRequest.idempotencyKey, input.idempotencyKey), eq(checkoutRequest.buyerUserId, input.buyerRef.userId), isNull(checkoutRequest.orderId),
      ))
    }
    const [claimed] = await tx.insert(checkoutRequest).values({
      idempotencyKey: input.idempotencyKey,
      buyerUserId: input.buyerRef.userId,
      requestHash,
      promoCode: input.promoCode,
    }).onConflictDoNothing({ target: checkoutRequest.idempotencyKey }).returning()

    if (!claimed) {
      // Conflict waiting has completed. Read the winner under a fresh statement snapshot.
      const [existing] = await tx.select().from(checkoutRequest)
        .where(eq(checkoutRequest.idempotencyKey, input.idempotencyKey))
      if (!existing || existing.buyerUserId !== input.buyerRef.userId
        || existing.requestHash !== requestHash || !existing.orderId) {
        throw new CheckoutRequestConflictError()
      }
      const saved = await getOrderById(ordersTx, { userId: input.buyerRef.userId, capabilities: [] }, existing.orderId)
      if (!saved) throw new CheckoutRequestConflictError()
      // The sums changed since, and the buyer saw the new ones. This order would take the earlier total.
      const waits = saved.status === 'pending' || saved.status === 'charging'
      if (waits && input.total !== undefined && input.total !== saved.total) throw new CheckoutRequestConflictError()
      await onOrder?.(ordersTx, saved.id, false)
      return resolvePhase1Action(ordersTx, saved, input.buyerRef.userId)
    }

    const [legacy] = await tx.select().from(orderTable)
      .where(eq(orderTable.idempotencyKey, input.idempotencyKey)).limit(1)
    if (legacy) {
      if (legacy.buyerUserId !== input.buyerRef.userId) throw new CheckoutRequestConflictError()
      throw new CheckoutReplayUnavailableError(legacy.id)
    }

    // In two tabs at once, the other one can have the cart by now, and the code with it.
    const refused = async (reason: PromoRejectReason) => await cartOf?.taken(ordersTx) ?? new CheckoutValidationError('PROMO_REJECTED', undefined, reason)
    const { amounts, quote, question } = await priceCheckout(deps, tx, input, (asked) => checkPromo(promoTx, asked))
    if (quote.promo?.ok === false) throw await refused(quote.promo.reason)
    if (quote.shipping === null) throw new CheckoutValidationError('DELIVERY_REQUIRED')
    if (input.total !== undefined && input.total !== amounts.total) throw totalChanged(amounts)
    // Now, because an order that the provider can never take the money for would stay open.
    if (amounts.total > 0n) deps.provider.checkAmount?.(amounts.total, input.currency)
    if (question) {
      // Last, because every other buyer with the same code waits from here on.
      const used = await redeemPromo(promoTx, { ...question, checkoutId: await useOf(input.idempotencyKey) })
      if (!used.ok) throw await refused(used.reason)
      // Somebody changed the promotion since the lines above.
      if (used.discount.total !== quote.discount) throw totalChanged((await priceCheckout(deps, tx, input, async () => used)).amounts)
    }
    let created: Order
    try {
      created = await createOrder(ordersTx, {
        idempotencyKey: input.idempotencyKey, buyerRef: input.buyerRef, currency: input.currency, priceMode: input.priceMode, ...amounts,
      }, { onConflict: 'reject' })
    } catch (error) {
      if (isOrderIdempotencyConflictError(error)) throw new CheckoutRequestConflictError()
      throw error
    }
    assertBuyerOwnsOrder(created, input.buyerRef.userId)
    const bound = await tx.update(checkoutRequest).set({ orderId: created.id }).where(and(
      eq(checkoutRequest.idempotencyKey, input.idempotencyKey),
      eq(checkoutRequest.buyerUserId, input.buyerRef.userId),
      eq(checkoutRequest.requestHash, requestHash),
      isNull(checkoutRequest.orderId),
    )).returning({ id: checkoutRequest.orderId })
    if (bound.length !== 1) throw new CheckoutRequestConflictError()
    await cartOf?.claim(ordersTx, created.id)
    await onOrder?.(ordersTx, created.id, true)
    if (created.total > 0n) return resolvePhase1Action(ordersTx, created, input.buyerRef.userId)
    // Nobody has to pay, so the order is paid now, and never waits for a provider.
    await markPaid(ordersTx, created.id, `free:${created.id}`)
    const paid = await getOrderById(ordersTx, system, created.id)
    if (!paid) throw new OrderNotChargeableError(created.id)
    await deps.onSettle?.(tx, paid)
    return { action: 'paid' as const, order: paid }
  })
  const made = cartOf ? await cartOf.begin(makeOrder) : await makeOrder()
  // The buyer has paid for this cart, or the money is on its way.
  if ('first' in made) return { orderId: made.first }
  const { action, order } = made

  if (action === 'paid') {
    return order.total === 0n && order.status === 'paid' ? { orderId: order.id, free: true } : { orderId: order.id }
  }

  if (action === 'resume') {
    const clientSecret = await readCheckoutSession(
      deps.db as unknown as Querier<OrdersSchema>,
      order.id,
    )
    return clientSecret
      ? { orderId: order.id, clientSecret }
      : { orderId: order.id }
  }

  // Provider call only: a throw here may mean the card WAS charged, so it must
  // never blind-fail the order. Wrap as PaymentFailedError (INV-2b). settleCheckout
  // and upsertCheckoutSession run OUTSIDE this try — their throws (notably
  // FulfillmentIncompleteError, the INV-1 webhook-redelivery heal trigger) must
  // surface unwrapped to the retrying buyer, not be mislabeled as a 402.
  let result: ChargeResult
  try {
    result = await settleCharge(
      {
        chargeKey: buildChargeKey(order.id),
        amount: order.total,
        currency: order.currency,
      },
      { ...deps, ledger: dbLedger(deps.db) },
    )
  } catch (e) {
    if (isChargeIntentPendingError(e)) {
      return { orderId: order.id }
    }
    throw new PaymentFailedError(e)
  }

  if (result.kind === 'requires_client_action') {
    await cartOf?.keep(order.id, result.providerRef)
    await upsertCheckoutSession(
      deps.db as unknown as Querier<OrdersSchema>,
      order.id,
      result.clientSecret,
    )
    return { orderId: order.id, clientSecret: result.clientSecret }
  }

  if (result.kind === 'requires_redirect') {
    throw new PaymentFailedError(
      new Error('commerce-checkout does not support hosted-redirect provider results'),
    )
  }

  // The money is here. When the next lines are cut off, the cart still finds this payment.
  await cartOf?.keep(order.id, result.providerRef)
  await settleCheckout(deps, order.id, result.providerRef, result.amount, result.currency)
  return { orderId: order.id }
}
