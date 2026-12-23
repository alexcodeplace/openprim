import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { Actor } from '@openprim/commerce-orders'
import { saveCommissionRate } from '../commission.js'
import { sellerProfile, sellerTerms, sellerTermRule, sellerService, type MarketplaceSettlementSchema } from './schema.js'
import { ensureProfile, loadTerms, now, ownedVendor, profileView, vendorById } from './rows.js'
import { integrity, safely, SellerSettlementError } from './errors.js'
import type { ConfigureSellerTermsInput, SellerProfile, SellerShippingInput, SellerTerms } from './types.js'
import * as v from './validate.js'

export async function configureSellerShipping<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actorInput: Actor, value: SellerShippingInput): Promise<SellerProfile> {
  getTransactionIdentity(tx)
  const actor = v.actor(actorInput), input = v.shipping(value)
  return safely(() => tx.transaction(async scoped => {
    const seller = await ownedVendor(scoped, actor.userId, true)
    if (!seller) throw new SellerSettlementError('SELLER_NOT_FOUND')
    if (seller.status === 'suspended') throw new SellerSettlementError('SELLER_INVALID_STATE')
    const services = v.ownedServices(input, seller.id)
    const profile = await ensureProfile(scoped, seller)
    if (seller.status === 'approved') {
      if (profile.activeTermsId === null) throw new SellerSettlementError('SELLER_UNCONFIGURED')
      const terms = await loadTerms(scoped, seller.id, profile.activeTermsId)
      if (services.some(service => !terms.value.rules.some(rule => rule.currency === service.currency))) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    }
    const [updated] = await scoped.update(sellerProfile).set({ origin: input.origin }).where(eq(sellerProfile.vendorId, seller.id)).returning()
    integrity(updated !== undefined && v.serialize(v.address(updated.origin)) === v.serialize(input.origin))
    await scoped.delete(sellerService).where(eq(sellerService.vendorId, seller.id))
    const inserted = await scoped.insert(sellerService).values(services.map(service => ({ vendorId: seller.id, serviceId: service.id,
      method: service.method, currency: service.currency, priceMode: service.priceMode, amountMinor: service.amountMinor,
      freeThresholdMinor: service.freeThresholdMinor, countries: [...service.countries], pickupLocationId: service.pickupLocationId ?? null })))
      .returning({ serviceId: sellerService.serviceId })
    integrity(inserted.length === services.length && new Set(inserted.map(row => row.serviceId)).size === services.length)
    const result = await profileView(scoped, seller)
    integrity(v.serialize(result.services) === v.serialize(services))
    return result
  }))
}

export async function configureSellerTerms<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actorInput: Actor, value: ConfigureSellerTermsInput): Promise<SellerTerms> {
  getTransactionIdentity(tx)
  const actor = v.admin(actorInput), input = v.terms(value), requestHash = await v.hash({ actorUserId: actor.userId, input })
  return safely(() => tx.transaction(async scoped => {
    const seller = await vendorById(scoped, input.vendorId, true)
    if (!seller) throw new SellerSettlementError('SELLER_NOT_FOUND')
    const [existing] = await scoped.select().from(sellerTerms).where(and(eq(sellerTerms.vendorId, seller.id), eq(sellerTerms.operationId, input.operationId))).limit(1)
    if (existing) {
      if (existing.requestHash !== requestHash) throw new SellerSettlementError('SELLER_CONFLICT')
      return (await loadTerms(scoped, seller.id, existing.id)).value
    }
    await ensureProfile(scoped, seller)
    if (seller.status === 'approved') {
      const services = await scoped.select({ currency: sellerService.currency }).from(sellerService).where(eq(sellerService.vendorId, seller.id))
      if (!services.length || services.some(service => !input.rules.some(rule => rule.currency === service.currency))) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    }
    const [stored] = await scoped.insert(sellerTerms).values({ vendorId: seller.id, operationId: input.operationId, requestHash,
      actorUserId: actor.userId, merchandiseFeeBasisPoints: input.merchandiseFeeBasisPoints,
      shippingFeeBasisPoints: input.shippingFeeBasisPoints, createdAt: await now(scoped) }).returning()
    integrity(stored !== undefined && stored.requestHash === requestHash && stored.vendorId === seller.id
      && stored.merchandiseFeeBasisPoints === input.merchandiseFeeBasisPoints && stored.shippingFeeBasisPoints === input.shippingFeeBasisPoints)
    const rules = await scoped.insert(sellerTermRule).values(input.rules.map(rule => ({ termsId: stored.id, ...rule }))).returning()
    integrity(rules.length === input.rules.length)
    await saveCommissionRate(scoped, seller.id, input.merchandiseFeeBasisPoints)
    const [updated] = await scoped.update(sellerProfile).set({ activeTermsId: stored.id, shippingFeeBasisPoints: input.shippingFeeBasisPoints })
      .where(eq(sellerProfile.vendorId, seller.id)).returning()
    const current = await vendorById(scoped, seller.id)
    integrity(updated !== undefined && updated.activeTermsId === stored.id && updated.shippingFeeBasisPoints === input.shippingFeeBasisPoints
      && current !== null && current.commissionBps === input.merchandiseFeeBasisPoints)
    const result = (await loadTerms(scoped, seller.id, stored.id)).value
    integrity(v.serialize(result.rules) === v.serialize(input.rules))
    return result
  }))
}
