import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { PromotionError } from './errors.js'
import * as input from './input.js'
import { clock, loadPromotion, ownedBy, withRecipients } from './reads.js'
import { promo, promoRecipient, promoReservation, type PromotionsSchema } from './schema.js'
import type { CreatePromotionInput, ManagedPromotion, PromotionDefinition, PromotionOwner, PromotionTarget, ReplacePromotionInput } from './types.js'

function values(definition: PromotionDefinition, owner: PromotionOwner): typeof promo.$inferInsert {
  return {
    code: definition.code, kind: definition.kind, valueBps: definition.valueBps ?? null,
    valueAmount: definition.valueAmount ?? null, currency: definition.currency ?? null,
    maxDiscountAmount: definition.maxDiscountAmount ?? null,
    bogoBuyQty: definition.bogo?.buyQty ?? null, bogoGetQty: definition.bogo?.getQty ?? null,
    scope: definition.scope, eligibility: definition.eligibility,
    funder: owner.vendorId === null ? 'platform' : 'vendor', vendorId: owner.vendorId,
    maxUses: definition.maxUses ?? null, perUserCap: definition.perUserCap ?? null,
    startsAt: definition.startsAt ?? null, endsAt: definition.endsAt ?? null,
    minOrderAmount: definition.minOrderAmount ?? null, maxOrderAmount: definition.maxOrderAmount ?? null,
    active: definition.active,
  }
}
async function replaceRecipients<S extends PromotionsSchema>(tx: PostgresTransaction<S>, promoId: string, recipients: string[]): Promise<void> {
  await tx.delete(promoRecipient).where(eq(promoRecipient.promoId, promoId))
  if (recipients.length) await tx.insert(promoRecipient).values(recipients.map(userId => ({ promoId, userId })))
}

/**
 * Saves a promotion, once per `operationId`. A promotion of a vendor is paid by them, and one without a vendor by the shop.
 */
export async function createPromotion<S extends PromotionsSchema>(
  tx: PostgresTransaction<S>, ownerInput: PromotionOwner, value: CreatePromotionInput,
): Promise<ManagedPromotion> {
  getTransactionIdentity(tx)
  const owner = input.owner(ownerInput)
  input.object(value, 'input')
  const operationId = input.opaque(value.operationId, 'operationId')
  const definition = input.definition(value.definition)
  const recipients = input.recipients(value.recipientUserIds, definition)
  const creationHash = await input.hash({ owner, operationId, definition, recipients })
  return tx.transaction(async savepoint => {
    const now = await clock(savepoint)
    const [created] = await savepoint.insert(promo).values({ ...values(definition, owner), operationId, creationHash, createdAt: now, updatedAt: now })
      .onConflictDoNothing().returning()
    if (created) {
      await replaceRecipients(savepoint, created.id, recipients)
      return (await withRecipients(savepoint, [created]))[0]!
    }
    const [prior] = await savepoint.select().from(promo).where(and(ownedBy(owner), eq(promo.operationId, operationId))).limit(1).for('update')
    if (!prior || prior.creationHash !== creationHash) throw new PromotionError('PROMOTION_CONFLICT')
    return (await withRecipients(savepoint, [prior]))[0]!
  })
}

/** Changes everything about a promotion but its code, as long as nobody has used it. After that, make a new one. */
export async function replacePromotion<S extends PromotionsSchema>(
  tx: PostgresTransaction<S>, target: PromotionTarget, value: ReplacePromotionInput,
): Promise<ManagedPromotion> {
  getTransactionIdentity(tx)
  const { promoId, ...owner } = input.promotionTarget(target)
  input.object(value, 'input')
  const definition = input.definition(value.definition)
  const recipients = input.recipients(value.recipientUserIds, definition)
  return tx.transaction(async savepoint => {
    const original = await loadPromotion(savepoint, owner, promoId)
    if (original.code !== definition.code) throw new PromotionError('PROMOTION_CONFLICT')
    const [reservation] = await savepoint.select({ id: promoReservation.id }).from(promoReservation).where(eq(promoReservation.promoId, promoId)).limit(1)
    if (original.sealedAt !== null || original.uses > 0 || reservation) throw new PromotionError('PROMOTION_POLICY_LOCKED')
    const [updated] = await savepoint.update(promo).set({ ...values(definition, owner), updatedAt: await clock(savepoint) })
      .where(and(eq(promo.id, promoId), ownedBy(owner))).returning()
    if (!updated) throw new PromotionError('PROMOTION_INTEGRITY')
    await replaceRecipients(savepoint, promoId, recipients)
    return (await withRecipients(savepoint, [updated]))[0]!
  })
}

/** Switches a promotion on or off. Discounts that buyers have already stay. */
export async function setPromotionActive<S extends PromotionsSchema>(
  tx: PostgresTransaction<S>, target: PromotionTarget, activeInput: boolean,
): Promise<ManagedPromotion> {
  getTransactionIdentity(tx)
  const { promoId, ...owner } = input.promotionTarget(target)
  const active = input.flag(activeInput, 'active')
  return tx.transaction(async savepoint => {
    await loadPromotion(savepoint, owner, promoId)
    const [updated] = await savepoint.update(promo).set({ active, updatedAt: await clock(savepoint) })
      .where(and(eq(promo.id, promoId), ownedBy(owner))).returning()
    if (!updated) throw new PromotionError('PROMOTION_INTEGRITY')
    return (await withRecipients(savepoint, [updated]))[0]!
  })
}

/** Makes sure that nobody changes the promotion any more. It can still be switched on and off. */
export async function sealPromotionPolicy<S extends PromotionsSchema>(
  tx: PostgresTransaction<S>, target: PromotionTarget,
): Promise<ManagedPromotion> {
  getTransactionIdentity(tx)
  const { promoId, ...owner } = input.promotionTarget(target)
  return tx.transaction(async savepoint => {
    const original = await loadPromotion(savepoint, owner, promoId)
    if (original.sealedAt !== null) return (await withRecipients(savepoint, [original]))[0]!
    const now = await clock(savepoint)
    const [sealed] = await savepoint.update(promo).set({ sealedAt: now, updatedAt: now })
      .where(and(eq(promo.id, promoId), ownedBy(owner))).returning()
    if (!sealed) throw new PromotionError('PROMOTION_INTEGRITY')
    return (await withRecipients(savepoint, [sealed]))[0]!
  })
}
