import { and, eq, isNull } from 'drizzle-orm'
import type { Cart } from '@openprim/commerce-cart'
import { product, variant, variantPrice } from '@openprim/commerce-catalog'
import {
  claimForCharge,
  createOrder,
  order as orderTable,
  isOrderIdempotencyConflictError,
  getOrderById,
  isOrderNotChargeableError as isOrdersNotChargeableError,
  OrderIntegrityError,
  OrderValidationError,
  type NewOrder,
  type NewOrderLine,
  type NewVendorSplit,
  type Order,
  type OrdersSchema,
} from '@openprim/commerce-orders'
import { settleCharge, type ChargeResult } from '@openprim/billing'
import type { Querier, PostgresTransaction } from '@openprim/db'
import { system } from '@openprim/util/actor'
import {
  EU_VAT_SCHEDULES,
  IL_VAT_SCHEDULE,
  resolveVatRate,
  type VatScheduleEntry,
} from '@openprim/tax/rates-table'
import { buildChargeKey } from './charge-key.js'
import {
  CheckoutValidationError,
  CheckoutRequestConflictError,
  CheckoutReplayUnavailableError,
  OrderNotChargeableError,
  PaymentFailedError,
} from './errors.js'
import { checkoutRequest, checkoutSession } from './schema.js'
import { onePerCart } from './one-per-cart.js'
import { checkoutRequestHash, copyCheckoutInput } from './request.js'
import { settleCheckout } from './settle.js'
import type {
  CatalogEntry,
  CatalogSnapshot,
  CheckoutDeps,
  CheckoutInput,
  PricedLine,
} from './types.js'
import { validateCheckout } from './validate.js'

type Phase1Action = 'charge' | 'resume' | 'paid'

function isChargeIntentPendingError(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { code?: unknown }).code === 'CHARGE_INTENT_PENDING'
  )
}

function resolveVatSchedule(country: string): readonly VatScheduleEntry[] {
  if (country === 'IL') {
    return IL_VAT_SCHEDULE
  }
  const eu = EU_VAT_SCHEDULES[country]
  if (eu) {
    return eu
  }
  throw new CheckoutValidationError('UNKNOWN_COUNTRY')
}

function hostTodayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function isProductAvailable(
  status: string,
  availableFrom: Date | null,
  availableUntil: Date | null,
  now: Date,
): boolean {
  if (status !== 'active') {
    return false
  }
  if (availableFrom !== null && availableFrom > now) {
    return false
  }
  if (availableUntil !== null && availableUntil <= now) {
    return false
  }
  return true
}

async function loadCatalogEntry(
  db: Querier<OrdersSchema>,
  variantId: string,
  currency: string,
  now: Date,
): Promise<CatalogEntry | undefined> {
  const [variantRow] = await db.select().from(variant).where(and(eq(variant.id, variantId), eq(variant.status, 'active')))
  if (!variantRow) {
    return undefined
  }

  const [productRow] = await db
    .select()
    .from(product)
    .where(eq(product.id, variantRow.productId))
  if (!productRow) {
    return undefined
  }

  const [priceRow] = await db
    .select()
    .from(variantPrice)
    .where(and(eq(variantPrice.variantId, variantId), eq(variantPrice.currency, currency)))

  if (!priceRow) {
    return undefined
  }

  return {
    available: isProductAvailable(
      productRow.status,
      productRow.availableFrom,
      productRow.availableUntil,
      now,
    ),
    price: {
      amount: priceRow.amount,
      currency: priceRow.currency,
      priceMode: priceRow.priceMode,
    },
    kind: productRow.kind,
    title: productRow.title,
    vendorId: productRow.vendorId,
  }
}

async function buildCatalogSnapshot(
  db: Querier<OrdersSchema>,
  cart: Cart,
  currency: string,
): Promise<CatalogSnapshot> {
  const now = new Date()
  const snapshot = new Map<string, CatalogEntry>()
  const variantIds = [...new Set(cart.lines.map((line) => line.variantId))]

  for (const variantId of variantIds) {
    const entry = await loadCatalogEntry(db, variantId, currency, now)
    if (entry) {
      snapshot.set(variantId, entry)
    }
  }

  return snapshot
}

function mapValidationError(
  result: Extract<ReturnType<typeof validateCheckout>, { ok: false }>,
): never {
  throw new CheckoutValidationError(result.error, result.stale)
}

// The billing seam carries amounts as number — a total past MAX_SAFE_INTEGER
// would silently charge a rounded amount (same cap as executeRefund's).
function assertChargeableTotal(total: bigint): void {
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new OrderValidationError('total')
  }
}

function aggregateOrderAmounts(lines: PricedLine[]): {
  subtotal: bigint
  tax: bigint
  total: bigint
} {
  let subtotal = 0n
  let tax = 0n
  let total = 0n

  for (const line of lines) {
    const qty = BigInt(line.qty)
    subtotal += line.unitNet * qty
    tax += line.vat * qty
    total += line.lineTotal
  }

  if (subtotal + tax !== total) {
    throw new OrderIntegrityError('total')
  }

  assertChargeableTotal(total)

  return { subtotal, tax, total }
}

function buildOrderLines(
  cart: Cart,
  pricedLines: PricedLine[],
  catalog: CatalogSnapshot,
  currency: string,
): NewOrderLine[] {
  const pricedByVariant = new Map(pricedLines.map((line) => [line.variantId, line]))

  return cart.lines.map((line) => {
    const priced = pricedByVariant.get(line.variantId)
    const entry = catalog.get(line.variantId)
    if (!priced || !entry) {
      throw new CheckoutValidationError('STALE_ITEMS')
    }

    return {
      variantId: line.variantId,
      kind: entry.kind,
      qty: line.qty,
      unitPrice: priced.unitNet,
      lineTotal: priced.unitNet * BigInt(line.qty),
      currency,
      // Money attribution reads the CATALOG's vendorId, never the cart line's —
      // a cart line is client-shaped (cart's addLine action carries vendorId),
      // so trusting it would let a forged cart route a split to any vendor.
      vendorId: entry.vendorId ?? null,
    }
  })
}

function buildVendorSplits(
  cart: Cart,
  pricedLines: PricedLine[],
  catalog: CatalogSnapshot,
): NewVendorSplit[] {
  const pricedByVariant = new Map(pricedLines.map((line) => [line.variantId, line]))
  const totals = new Map<string | null, bigint>()

  for (const line of cart.lines) {
    const priced = pricedByVariant.get(line.variantId)
    const entry = catalog.get(line.variantId)
    if (!priced || !entry) {
      throw new CheckoutValidationError('STALE_ITEMS')
    }
    const vendorId = entry.vendorId ?? null
    totals.set(vendorId, (totals.get(vendorId) ?? 0n) + priced.lineTotal)
  }

  // funder drives refund/clawback attribution (orders div 4): a vendor split is
  // absorbed by the vendor, the platform bucket by the platform.
  return [...totals.entries()].map(([vendorId, amount]) => ({
    vendorId,
    amount,
    funder: vendorId === null ? ('platform' as const) : ('vendor' as const),
  }))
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

export async function startCheckout<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  input: CheckoutInput,
): Promise<{ orderId: string; clientSecret?: string }> {
  return startCheckoutWith(deps, input)
}

/** `onOrder` runs in the transaction that makes the order, or finds the one that an earlier call made. */
export async function startCheckoutWith<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  rawInput: CheckoutInput,
  onOrder?: (tx: PostgresTransaction<OrdersSchema>, orderId: string, isNew: boolean) => Promise<void>,
): Promise<{ orderId: string; clientSecret?: string }> {
  const input = copyCheckoutInput(rawInput)
  const requestHash = await checkoutRequestHash(input)
  const cartOf = deps.onePerCart && onePerCart(deps, deps.onePerCart, {
    buyerUserId: input.buyerRef.userId, cartId: rawInput.cart.id, idempotencyKey: input.idempotencyKey,
  })
  const makeOrder = () => deps.db.transaction(async tx => {
    const ordersTx = tx as unknown as PostgresTransaction<OrdersSchema>
    const [claimed] = await tx.insert(checkoutRequest).values({
      idempotencyKey: input.idempotencyKey,
      buyerUserId: input.buyerRef.userId,
      requestHash,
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
      await onOrder?.(ordersTx, saved.id, false)
      return resolvePhase1Action(ordersTx, saved, input.buyerRef.userId)
    }

    const [legacy] = await tx.select().from(orderTable)
      .where(eq(orderTable.idempotencyKey, input.idempotencyKey)).limit(1)
    if (legacy) {
      if (legacy.buyerUserId !== input.buyerRef.userId) throw new CheckoutRequestConflictError()
      throw new CheckoutReplayUnavailableError(legacy.id)
    }

    const cart = input.cart
    if (cart.lines.some(line => line.price.priceMode !== input.priceMode)) {
      throw new CheckoutValidationError('INVALID_INPUT')
    }
    const vatRate = resolveVatRate(resolveVatSchedule(input.buyerCountry), hostTodayIso())
    const catalog = await buildCatalogSnapshot(ordersTx, cart, input.currency)
    const validation = validateCheckout({ cart, catalog, currency: input.currency, priceMode: input.priceMode, vatRate })
    if (!validation.ok) mapValidationError(validation)

    const { subtotal, tax, total } = aggregateOrderAmounts(validation.lines)
    const newOrder: NewOrder = {
      idempotencyKey: input.idempotencyKey,
      buyerRef: input.buyerRef,
      currency: input.currency,
      priceMode: input.priceMode,
      subtotal,
      tax,
      discount: 0n,
      total,
      lines: buildOrderLines(cart, validation.lines, catalog, input.currency),
      splits: buildVendorSplits(cart, validation.lines, catalog),
    }
    let created: Order
    try {
      created = await createOrder(ordersTx, newOrder, { onConflict: 'reject' })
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
    return resolvePhase1Action(ordersTx, created, input.buyerRef.userId)
  })
  const made = cartOf ? await cartOf.begin(makeOrder) : await makeOrder()
  // The buyer has paid for this cart, or the money is on its way.
  if ('first' in made) return { orderId: made.first }
  const { action, order } = made

  if (action === 'paid') {
    return { orderId: order.id }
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
  assertChargeableTotal(order.total)

  let result: ChargeResult
  try {
    result = await settleCharge(
      {
        chargeKey: buildChargeKey(order.id),
        amount: Number(order.total),
        currency: order.currency,
      },
      deps,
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
