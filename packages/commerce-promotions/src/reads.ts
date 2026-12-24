import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { cursorAfter, exactTime, olderThan, type Querier, readCursor } from '@openprim/db'
import { PromotionError } from './errors.js'
import * as input from './input.js'
import { promo, promoRecipient, type PromotionsSchema } from './schema.js'
import type { ManagedPromotion, Promo, PromoEligibility, PromoFunder, PromoKind, PromoScope, PromotionOwner, PromotionTarget } from './types.js'

export type PromotionRow = typeof promo.$inferSelect

export function rowToPromo(row: typeof promo.$inferSelect): Promo {
  const kind = row.kind as PromoKind
  const result: Promo = {
    id: row.id,
    code: row.code,
    kind,
    scope: row.scope as PromoScope,
    eligibility: row.eligibility as PromoEligibility,
    funder: row.funder as PromoFunder,
    active: row.active,
    vendorId: row.vendorId ?? null,
  }

  if (row.valueBps != null) {
    result.percent = row.valueBps / 100
  }
  if (row.valueAmount != null) {
    result.valueAmount = row.valueAmount
  }
  if (row.currency != null) {
    result.currency = row.currency
  }
  if (row.maxDiscountAmount != null) {
    result.maxDiscountAmount = row.maxDiscountAmount
  }
  if (kind === 'bogo' && row.bogoBuyQty != null && row.bogoGetQty != null) {
    result.bogo = { buyQty: row.bogoBuyQty, getQty: row.bogoGetQty }
  }
  if (row.maxUses != null) {
    result.maxUses = row.maxUses
  }
  if (row.perUserCap != null) {
    result.perUserCap = row.perUserCap
  }
  if (row.startsAt != null) {
    result.startsAt = row.startsAt
  }
  if (row.endsAt != null) {
    result.endsAt = row.endsAt
  }
  if (row.minOrderAmount != null) {
    result.minOrderAmount = row.minOrderAmount
  }
  if (row.maxOrderAmount != null) {
    result.maxOrderAmount = row.maxOrderAmount
  }

  return result
}

export const ownedBy = ({ vendorId }: PromotionOwner) => vendorId === null ? isNull(promo.vendorId) : eq(promo.vendorId, vendorId)

/** The time of the database, so that all your servers agree on when a promotion ends. */
export async function clock<S extends PromotionsSchema>(q: Querier<S>): Promise<Date> {
  const [row] = await q.execute<{ now: string }>(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const now = new Date(Number(row?.now))
  if (Number.isNaN(now.getTime())) throw new PromotionError('PROMOTION_INTEGRITY')
  return now
}

export async function loadPromotion<S extends PromotionsSchema>(q: Querier<S>, owner: PromotionOwner, promoId: string): Promise<PromotionRow> {
  const [row] = await q.select().from(promo).where(and(eq(promo.id, promoId), ownedBy(owner))).limit(1).for('update')
  if (!row) throw new PromotionError('PROMOTION_NOT_FOUND')
  return row
}

export async function withRecipients<S extends PromotionsSchema>(q: Querier<S>, rows: PromotionRow[]): Promise<ManagedPromotion[]> {
  if (rows.length === 0) return []
  const recipients = await q.select().from(promoRecipient).where(inArray(promoRecipient.promoId, rows.map(({ id }) => id))).orderBy(asc(promoRecipient.userId))
  return rows.map((row) => ({
    promotion: rowToPromo(row), uses: row.uses, sealedAt: row.sealedAt,
    recipientUserIds: recipients.filter(({ promoId }) => promoId === row.id).map(({ userId }) => userId),
  }))
}

export async function getPromotion<S extends PromotionsSchema>(q: Querier<S>, target: PromotionTarget): Promise<ManagedPromotion | null> {
  const { promoId, ...owner } = input.promotionTarget(target)
  const [found] = await withRecipients(q, await q.select().from(promo).where(and(eq(promo.id, promoId), ownedBy(owner))).limit(1))
  return found ?? null
}

/** The newest first. Pass `nextCursor` as `cursor` for the next page. It is null at the end. */
export async function listPromotions<S extends PromotionsSchema>(
  q: Querier<S>, ownerInput: PromotionOwner, { limit: wanted = 50, cursor }: { limit?: number; cursor?: string | null } = {},
): Promise<{ items: ManagedPromotion[]; nextCursor: string | null }> {
  const owner = input.owner(ownerInput)
  const limit = input.integer(wanted, 'limit', 100)
  const after = cursor === undefined || cursor === null ? undefined : readCursor(cursor)
  if (after === null) throw new PromotionError('PROMOTION_INVALID_INPUT', 'cursor')
  const rows = await q.select({ row: promo, time: exactTime(promo.createdAt) }).from(promo)
    .where(and(ownedBy(owner), after && olderThan(promo.createdAt, promo.id, after)))
    .orderBy(desc(promo.createdAt), desc(promo.id)).limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    items: await withRecipients(q, page.map(({ row }) => row)),
    nextCursor: rows.length > limit && last ? cursorAfter({ createdAt: last.time, id: last.row.id }) : null,
  }
}
