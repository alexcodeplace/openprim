import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import { applyPromo } from './apply.js'
import { PromotionError } from './errors.js'
import * as input from './input.js'
import { clock, ownedBy, type PromotionRow, rowToPromo } from './reads.js'
import { promo, promoRecipient, promoReservation, promoReservationLine, type PromotionsSchema, promoUserUsage } from './schema.js'
import type { CheckPromoInput, DiscountResult, PromoOffer, PromoRedemption, RedeemPromoInput } from './types.js'
import { validatePromo } from './validate.js'

type Question = ReturnType<typeof input.question>
type Use = typeof promoReservation.$inferSelect

/** A day, the most that the column takes. A use has no end of its own: it counts until `releasePromo`. */
const HOLD_SECONDS = 86_400

/**
 * What this code would take off now. It saves nothing, so `redeemPromo` can still find that somebody else was faster. With the
 * `checkoutId` of a checkout that has used a code, that use doesn't count: ask so when a new checkout takes the place of it.
 */
export async function checkPromo<S extends PromotionsSchema>(db: Querier<S>, value: CheckPromoInput): Promise<PromoOffer> {
  const question = input.question(value)
  const checkoutId = value.checkoutId === undefined ? null : input.opaque(value.checkoutId, 'checkoutId')
  const [row] = await db.select().from(promo).where(hasCode(question)).orderBy(exactFirst(question)).limit(1)
  if (!row) return { ok: false, reason: 'not_found' }
  const [own] = checkoutId === null ? [] : await db.select().from(promoReservation)
    .where(and(eq(promoReservation.checkoutId, checkoutId), ne(promoReservation.state, 'released')))
  return offer(db, row, question, own)
}

/**
 * Uses a code for a checkout and counts it. Call it in the transaction that saves the order. Two buyers who want the last use wait for
 * each other here, and one of them gets `{ ok: false }`. For the same checkout, code and cart you get the first answer again and it
 * counts once. Another code or cart for the same `checkoutId` is a `PROMOTION_CONFLICT`: call `releasePromo` first.
 */
export async function redeemPromo<S extends PromotionsSchema>(tx: PostgresTransaction<S>, value: RedeemPromoInput): Promise<PromoRedemption> {
  getTransactionIdentity(tx)
  const question = input.question(value)
  const checkoutId = input.opaque(value.checkoutId, 'checkoutId')
  // Everybody who uses this promotion waits here, so nobody changes its counters after they are read.
  const [row] = await tx.select().from(promo).where(hasCode(question)).orderBy(exactFirst(question)).limit(1).for('update')
  const [before] = await tx.select().from(promoReservation).where(eq(promoReservation.checkoutId, checkoutId))
  if (before && before.state !== 'released') {
    const same = row?.id === before.promoId && before.requestHash === await requestHash(question, checkoutId, before)
    if (!same) throw new PromotionError('PROMOTION_CONFLICT')
    return { ok: true, promoId: before.promoId, redemptionId: before.id, discount: await savedDiscount(tx, before) }
  }
  if (!row) return { ok: false, reason: 'not_found' }
  // Two codes are two promotions, so the lock above doesn't stop a buyer who uses both at the same moment.
  if (row.eligibility.firstPurchaseOnly && question.userId !== null) await lock(tx, `@openprim/commerce-promotions:first-purchase ${question.userId}`)
  const answer = await offer(tx, row, question)
  if (!answer.ok) return answer
  const { discount } = answer

  if (before) {
    await tx.delete(promoReservationLine).where(eq(promoReservationLine.reservationId, before.id))
    await tx.delete(promoReservation).where(eq(promoReservation.id, before.id))
  }
  const now = await clock(tx)
  // An order that waits for its money uses up the first purchase, too. Otherwise the buyer could pay for two carts with the code.
  const chargedUser = question.userId !== null && (row.perUserCap !== null || row.eligibility.firstPurchaseOnly === true)
  const use = { codeSnapshot: row.code, holdSeconds: HOLD_SECONDS }
  const [saved] = await tx.insert(promoReservation).values({
    ...use, promoId: row.id, checkoutId, userId: question.userId, vendorId: question.vendorId, requestHash: await requestHash(question, checkoutId, use),
    currency: question.cart.currency, funder: discount.funder, amount: discount.total, chargedUser, state: 'consumed',
    createdAt: now, expiresAt: new Date(now.getTime() + HOLD_SECONDS * 1000),
  }).onConflictDoNothing().returning()
  // The same checkout used another code at the same moment.
  if (!saved) throw new PromotionError('PROMOTION_CONFLICT')
  await tx.insert(promoReservationLine).values(discount.perLine.map((line, position) => ({ ...line, reservationId: saved.id, position })))
  await tx.update(promo).set({ uses: sql`${promo.uses} + 1`, updatedAt: now }).where(eq(promo.id, row.id))
  if (chargedUser) {
    await tx.insert(promoUserUsage).values({ promoId: row.id, userId: question.userId!, uses: 1 }).onConflictDoUpdate({
      target: [promoUserUsage.promoId, promoUserUsage.userId], set: { uses: sql`${promoUserUsage.uses} + 1`, updatedAt: now },
    })
  }
  return { ...answer, redemptionId: saved.id }
}

/**
 * Gives a use back, because the buyer did not pay: call it when the order fails. True when there was one to give back, so it counts
 * once also when you call it again. After a refund it is your choice.
 */
export async function releasePromo<S extends PromotionsSchema>(tx: PostgresTransaction<S>, checkoutId: string): Promise<boolean> {
  getTransactionIdentity(tx)
  const ofCheckout = eq(promoReservation.checkoutId, input.opaque(checkoutId, 'checkoutId'))
  const [use] = await tx.select({ promoId: promoReservation.promoId }).from(promoReservation).where(ofCheckout)
  if (!use) return false
  // The promotion first, as in `redeemPromo`, so that the two never wait for each other.
  await tx.select({ id: promo.id }).from(promo).where(eq(promo.id, use.promoId)).for('update')
  const [released] = await tx.update(promoReservation).set({ state: 'released' }).where(and(ofCheckout, ne(promoReservation.state, 'released'))).returning()
  if (!released) return false
  const updatedAt = await clock(tx)
  await tx.update(promo).set({ uses: sql`greatest(${promo.uses} - 1, 0)`, updatedAt }).where(eq(promo.id, released.promoId))
  if (released.chargedUser && released.userId !== null) {
    await tx.update(promoUserUsage).set({ uses: sql`greatest(${promoUserUsage.uses} - 1, 0)`, updatedAt })
      .where(and(eq(promoUserUsage.promoId, released.promoId), eq(promoUserUsage.userId, released.userId)))
  }
  return true
}

/** Buyers type codes in small letters, too. */
const hasCode = ({ code, vendorId }: Question) => and(inArray(promo.code, [code, code.toUpperCase()]), ownedBy({ vendorId }))
const exactFirst = ({ code }: Question) => sql`${promo.code} <> ${code}`

/** `own` is a use that doesn't count. */
async function offer<S extends PromotionsSchema>(
  q: Querier<S>, row: PromotionRow, { userId, cart, isFirstPurchase, isMember, vendorId }: Question, own?: Use,
): Promise<PromoOffer> {
  // A buyer has one first purchase, so every code for it counts, and not only this one.
  const counts = row.eligibility.firstPurchaseOnly ? sql`${promo.eligibility} ->> 'firstPurchaseOnly' = 'true'` : eq(promo.id, row.id)
  const saved = userId === null ? [] : await q.select({ promoId: promo.id, uses: promoUserUsage.uses }).from(promoUserUsage)
    .innerJoin(promo, eq(promo.id, promoUserUsage.promoId)).where(and(eq(promoUserUsage.userId, userId), counts))
  const used = saved
    .map(({ promoId, uses }) => ({ promoId, uses: uses - (own?.chargedUser && own.userId === userId && own.promoId === promoId ? 1 : 0) }))
    .filter(({ uses }) => uses > 0)
  const [recipient] = userId === null ? [] : await q.select({ userId: promoRecipient.userId }).from(promoRecipient)
    .where(and(eq(promoRecipient.promoId, row.id), eq(promoRecipient.userId, userId)))
  const promotion = rowToPromo(row)
  // A vendor's promotion takes something off what they sell themselves. A minimum or maximum is about the whole cart.
  const theirs = vendorId === null ? cart : { ...cart, lines: cart.lines.filter((line) => line.vendorId === vendorId) }
  const answer = validatePromo(promotion, cart, {
    userId, isFirstPurchase: isFirstPurchase && used.length === 0, isMember, isAllowlisted: recipient !== undefined, now: await clock(q),
    uses: row.uses - (own?.promoId === row.id ? 1 : 0), usesByBuyer: used.find(({ promoId }) => promoId === row.id)?.uses ?? 0,
  })
  if (!answer.ok) return answer
  if (theirs.lines.length === 0) return { ok: false, reason: 'out_of_scope' }
  const discount = applyPromo(promotion, theirs)
  return discount.total > 0n ? { ok: true, promoId: row.id, discount } : { ok: false, reason: 'no_discount' }
}

const requestHash = (question: Question, checkoutId: string, { codeSnapshot, holdSeconds }: Pick<Use, 'codeSnapshot' | 'holdSeconds'>) =>
  input.hash({ checkoutId, userId: question.userId, vendorId: question.vendorId, code: codeSnapshot, holdSeconds, cart: question.cart })

async function savedDiscount<S extends PromotionsSchema>(q: Querier<S>, use: Use): Promise<DiscountResult> {
  const lines = await q.select().from(promoReservationLine).where(eq(promoReservationLine.reservationId, use.id)).orderBy(promoReservationLine.position)
  return { total: use.amount, funder: use.funder, perLine: lines.map(({ lineId, amount }) => ({ lineId, amount })) }
}
