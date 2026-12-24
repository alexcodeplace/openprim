import { and, asc, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { createOrder, type NewOrderLine } from '@openprim/commerce-orders'
import { bindOrderFinance, type OrderAccountFunding } from '@openprim/commerce-orders/finance'
import { reserve } from '@openprim/commerce-inventory'
import { getStockReservation } from '../commitments.js'
import { promo, promoReservation, redeemPromo, releasePromo, type PromoRedemption } from '@openprim/commerce-promotions'
import { ledgerAccounts, reserveAccountFunds } from '@openprim/ledger/accounts'
import { purchaseSession, purchaseLine, purchaseDelivery, purchaseProgram, purchaseProgramBudget, type PurchaseDbSchema } from './schema.js'
import type { Actor } from '@openprim/util/actor'
import type { PreparePurchaseInput, PurchaseAttributionFacts, PurchaseComposition, PurchaseView } from './types.js'
import { catalog } from './catalog.js'
import { quote } from './quote.js'
import { composition, selectMarket } from './config.js'
import { clock, lockCustomer, promiseHash, snapshot, view, type SessionRow } from './rows.js'
import { promotionQuestion } from './sources.js'
import { freezePrograms } from './programs.js'
import { buildChargeKey, creditReservationKey, purchaseOrderKey, stockHolder } from './keys.js'
import { PurchaseError, integrity, safely } from './errors.js'
import * as v from './validate.js'

/**
 * Nobody can pay a purchase that has expired, so the buyer gets its code back at once, and not only when the timer cancels it. Call it
 * with the customer locked: then no other call is about to claim the charge.
 */
async function freeExpiredCodes<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, buyerUserId: string, now: Date, code: string): Promise<void> {
  const expired = await tx.select({ id: purchaseSession.id }).from(purchaseSession).where(and(eq(purchaseSession.buyerUserId, buyerUserId),
    eq(purchaseSession.state, 'ready'), lte(purchaseSession.expiresAt, now), isNotNull(purchaseSession.promotionReservationId)))
  if (!expired.length) return
  const theirs = tx.select({ id: promoReservation.promoId }).from(promoReservation).where(inArray(promoReservation.checkoutId, expired.map(({ id }) => id)))
  // In one order, and together with the code that is wanted now. Otherwise two buyers who swap their codes wait for each other.
  await tx.select({ id: promo.id }).from(promo).where(or(inArray(promo.id, theirs), inArray(promo.code, [code, code.toUpperCase()]))).orderBy(asc(promo.id)).for('update')
  for (const { id } of expired) await releasePromo(tx, id)
}
/** One atomic original promise. Caller quantities/services select what to buy, never what it costs. */
export async function preparePurchase<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, actorValue: Actor,
  inputValue: PreparePurchaseInput, attributionValue: PurchaseAttributionFacts): Promise<PurchaseView> {
  getTransactionIdentity(tx)
  const actor = v.buyer(actorValue), input = v.request(inputValue), attribution = v.attribution(attributionValue), deps = composition(depsValue)
  // Purchases from earlier have the word quantity in this hash, so it stays in it.
  const requestHash = await v.hash({ buyerUserId: actor.userId, input: { ...input, lines: input.lines.map(line => ({ variantId: line.variantId, quantity: line.qty })) } })
  return safely(() => tx.transaction(async scoped => {
    const buyer = await lockCustomer(scoped, deps, actor.userId)
    const [existing] = await scoped.select().from(purchaseSession).where(and(eq(purchaseSession.buyerUserId, actor.userId),
      eq(purchaseSession.operationId, input.operationId))).for('update')
    if (existing) {
      if (existing.requestHash !== requestHash) throw new PurchaseError('PURCHASE_CONFLICT')
      return view(scoped, existing)
    }
    if (buyer.status !== 'active') throw new PurchaseError('PURCHASE_UNAVAILABLE', 'customer')
    const { market, programs } = selectMarket(deps, input.market, input.destinationCountry)
    const now = await clock(scoped)
    const selected = await catalog(scoped, deps, input, market, now)
    if (input.promotion?.vendorId !== null && input.promotion !== null && !selected.vendors.some(item => item.vendorId === input.promotion?.vendorId)) {
      throw new PurchaseError('PURCHASE_UNAVAILABLE', 'promotion')
    }
    const [created] = await scoped.insert(purchaseSession).values({ buyerUserId: actor.userId, operationId: input.operationId, requestHash,
      market: market.key, marketVersion: market.version, marketConfig: market, currency: market.currency, priceMode: market.priceMode,
      provider: market.provider, expiresAt: new Date(now.getTime() + market.holdSeconds * 1000), createdAt: now, updatedAt: now }).returning()
    integrity(created !== undefined)
    let row: SessionRow = created
    await scoped.insert(purchaseLine).values(selected.lines.map(line => ({ purchaseId: row.id, ...line })))
    let promotion: Extract<PromoRedemption, { ok: true }> | null = null
    if (input.promotion !== null) {
      await freeExpiredCodes(scoped, actor.userId, now, input.promotion.code)
      const used = await redeemPromo(scoped, { ...(await promotionQuestion(scoped, row, buyer.isMember)), ...input.promotion, checkoutId: row.id })
      if (!used.ok) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'promotion', used.reason)
      promotion = used
    }
    const quoted = await quote(scoped, deps, input, market, selected.lines, selected.vendors, programs, promotion?.discount ?? null)
    const orderLines: NewOrderLine[] = selected.lines.map(line => {
      const priced = quoted.pricing.lines.find(item => item.id === line.variantId)!
      return { variantId: line.variantId, kind: 'physical', qty: line.quantity, unitPrice: priced.unitNetMinor,
        lineTotal: priced.originalNetMinor, currency: market.currency, vendorId: line.vendorId,
        paidMinor: priced.totalMinor, taxMinor: priced.taxMinor }
    })
    const subtotal = orderLines.reduce((sum, line) => sum + line.lineTotal, 0n)
    const shipping = quoted.pricing.originalNetMinor - subtotal
    const shippingTaxMinor = quoted.pricing.taxMinor - orderLines.reduce((sum, line) => sum + (line.taxMinor ?? 0n), 0n)
    const cash = quoted.pricing.totalMinor - (input.credit?.amountMinor ?? 0n)
    if (cash > 0n) {
      try { deps.payments?.find(item => item.provider === market.provider)?.checkAmount?.(cash, market.currency) }
      catch (error) { throw new PurchaseError('PURCHASE_UNAVAILABLE', 'externalMinor', error instanceof Error ? error.message : undefined) }
    }
    const root = await createOrder(scoped, { idempotencyKey: purchaseOrderKey(row.id), buyerRef: { userId: row.buyerUserId },
      currency: market.currency, priceMode: market.priceMode, subtotal, shipping, shippingTaxMinor, tax: quoted.pricing.taxMinor,
      discount: quoted.pricing.discountNetMinor, total: quoted.pricing.totalMinor, lines: orderLines, splits: quoted.splits }, { onConflict: 'reject' })
    let expires = row.expiresAt.getTime()
    for (const line of selected.lines.slice().sort((a, b) => a.variantId.localeCompare(b.variantId))) {
      const held = await reserve(scoped, { variantId: line.variantId, qty: line.quantity, holderRef: stockHolder(row.id), now, ttlMs: market.holdSeconds * 1000 })
      const original = await getStockReservation(scoped, { reservationId: held.reservationId, holderRef: stockHolder(row.id) })
      integrity(original !== null && original.variantId === line.variantId && original.qty === line.quantity && original.releasedAt === null
        && original.consumedAt === null && original.committedAt === null)
      expires = Math.min(expires, original.expiresAt.getTime())
      const orderLineId = root.lines.find(item => item.variantId === line.variantId)?.id
      integrity(orderLineId !== undefined)
      const [bound] = await scoped.update(purchaseLine).set({ orderLineId, stockReservationId: held.reservationId })
        .where(and(eq(purchaseLine.purchaseId, row.id), eq(purchaseLine.variantId, line.variantId), isNull(purchaseLine.orderLineId))).returning()
      integrity(bound !== undefined && bound.orderLineId === orderLineId && bound.stockReservationId === held.reservationId)
    }
    let credit: OrderAccountFunding | null = null
    if (input.credit !== null) {
      if (input.credit.amountMinor > root.total) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'credit')
      const [account] = await scoped.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, input.credit.accountId),
        eq(ledgerAccounts.ownerRef, row.buyerUserId))).for('update')
      if (!account || account.currency !== root.currency || !market.creditPurposes.includes(account.purpose)) throw new PurchaseError('PURCHASE_NOT_FOUND')
      const held = await reserveAccountFunds(scoped, { accountId: account.id, ownerRef: row.buyerUserId,
        operationId: creditReservationKey(row.id), amountMinor: input.credit.amountMinor, currency: root.currency, use: 'purchase' })
      integrity(held.accountId === account.id && held.amountMinor === input.credit.amountMinor && held.state === 'reserved' && held.restoredMinor === 0n)
      credit = { accountId: account.id, ownerRef: row.buyerUserId, reservationId: held.id, amountMinor: held.amountMinor }
    }
    const externalMinor = root.total - (credit?.amountMinor ?? 0n)
    if (externalMinor > v.MAX_CASH) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'externalMinor')
    await bindOrderFinance(scoped, { orderId: root.id, chargeKey: buildChargeKey(root.id), provider: externalMinor > 0n ? market.provider : null,
      externalMinor, credit, items: quoted.items.map(item => ({ ...item, orderLineId: root.lines.find(line => line.variantId === item.id)?.id ?? null })) })
    await scoped.insert(purchaseDelivery).values(quoted.deliveries.map(item => ({ purchaseId: row.id, ...item })))
    if (programs.length) {
      await scoped.insert(purchaseProgram).values(programs.map((program, position) => ({ purchaseId: row.id, position, ...program })))
      await scoped.insert(purchaseProgramBudget).values(quoted.budgets.map(item => ({ purchaseId: row.id, ...item })))
    }
    const [linked] = await scoped.update(purchaseSession).set({ orderId: root.id, expiresAt: new Date(expires), promotionReservationId: promotion?.redemptionId ?? null })
      .where(and(eq(purchaseSession.id, row.id), eq(purchaseSession.state, 'preparing'))).returning()
    integrity(linked !== undefined && linked.orderId === root.id)
    row = linked
    await freezePrograms(scoped, deps, row, attribution)
    const complete = await snapshot(scoped, row, false)
    const completedAt = await clock(scoped)
    if (expires <= completedAt.getTime()) throw new PurchaseError('PURCHASE_EXPIRED')
    const [ready] = await scoped.update(purchaseSession).set({ state: 'ready', promiseHash: await promiseHash(complete), updatedAt: completedAt })
      .where(and(eq(purchaseSession.id, row.id), eq(purchaseSession.state, 'preparing'))).returning()
    integrity(ready !== undefined && ready.state === 'ready')
    return view(scoped, ready)
  }))
}
