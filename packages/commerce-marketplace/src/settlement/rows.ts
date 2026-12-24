import { and, asc, eq, sql } from 'drizzle-orm'
import type { Querier, PostgresTransaction } from '@openprim/db'
import type { Address } from '@openprim/commerce-fulfillment'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'
import { vendor } from '../schema.js'
import { vendorProfile, vendorService, vendorTermRule, vendorTerms, type MarketplaceSettlementSchema } from './schema.js'
import type { VendorProfile, VendorTerms } from './types.js'
import { integrity, isVendorSettlementError, VendorSettlementError } from './errors.js'
import * as v from './validate.js'

export type VendorRow = typeof vendor.$inferSelect
export type ProfileRow = typeof vendorProfile.$inferSelect
export type TermsRow = typeof vendorTerms.$inferSelect
export async function now<S extends MarketplaceSettlementSchema>(q: Querier<S>): Promise<Date> {
  const rows = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const [raw] = rows
  integrity(rows.length === 1 && typeof raw?.now === 'string' && /^-?\d{1,16}$/.test(raw.now))
  const millis = Number(raw.now), resultDate = new Date(millis)
  integrity(Number.isSafeInteger(millis) && Number.isFinite(resultDate.getTime()))
  return resultDate
}
export async function ownedVendor<S extends MarketplaceSettlementSchema>(q: Querier<S>, ownerUserId: string, lock = false): Promise<VendorRow | null> {
  const query = q.select().from(vendor).where(eq(vendor.ownerUserId, ownerUserId)).limit(1)
  return (await (lock ? query.for('update') : query))[0] ?? null
}
export async function vendorById<S extends MarketplaceSettlementSchema>(q: Querier<S>, id: string, lock = false): Promise<VendorRow | null> {
  const query = q.select().from(vendor).where(eq(vendor.id, id)).limit(1)
  return (await (lock ? query.for('update') : query))[0] ?? null
}
export async function ensureProfile<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, row: VendorRow): Promise<ProfileRow> {
  await tx.insert(vendorProfile).values({ vendorId: row.id, createdAt: await now(tx) }).onConflictDoNothing({ target: vendorProfile.vendorId })
  const [profile] = await tx.select().from(vendorProfile).where(eq(vendorProfile.vendorId, row.id)).for('update')
  integrity(profile !== undefined)
  return profile
}
export function fromStorage<T>(read: () => T): T {
  try { return read() }
  catch (error) {
    if (isVendorSettlementError(error)) throw new VendorSettlementError('SELLER_INTEGRITY')
    throw error
  }
}
export async function loadTerms<S extends MarketplaceSettlementSchema>(q: Querier<S>, vendorId: string, termsId: string): Promise<{ row: TermsRow; value: VendorTerms }> {
  const [row] = await q.select().from(vendorTerms).where(and(eq(vendorTerms.id, termsId), eq(vendorTerms.vendorId, vendorId))).limit(1)
  integrity(row !== undefined)
  const rules = await q.select().from(vendorTermRule).where(eq(vendorTermRule.termsId, termsId)).orderBy(asc(vendorTermRule.currency))
  const validated = fromStorage(() => {
    v.uuid(row.actorUserId, 'actorUserId'); v.uuid(row.id, 'termsId')
    integrity(/^[a-f0-9]{64}$/.test(row.requestHash))
    return v.terms({ vendorId, operationId: row.operationId, merchandiseFeeBasisPoints: row.merchandiseFeeBasisPoints,
      shippingFeeBasisPoints: row.shippingFeeBasisPoints, rules })
  })
  integrity(row.requestHash === await v.hash({ actorUserId: row.actorUserId, input: validated }))
  const value = { id: row.id, vendorId, operationId: validated.operationId, rules: [...validated.rules],
    createdAt: fromStorage(() => v.date(row.createdAt, 'createdAt')) }
  return { row, value }
}
export async function profileView<S extends MarketplaceSettlementSchema>(q: Querier<S>, row: VendorRow): Promise<VendorProfile> {
  const [profile] = await q.select().from(vendorProfile).where(eq(vendorProfile.vendorId, row.id)).limit(1)
  const serviceRows = await q.select().from(vendorService).where(eq(vendorService.vendorId, row.id)).orderBy(asc(vendorService.serviceId))
  const result = fromStorage(() => {
    v.uuid(row.id, 'vendorId'); v.uuid(row.ownerUserId, 'ownerUserId')
    integrity(['pending', 'approved', 'suspended'].includes(row.status))
    v.text(row.name, 'name'); v.integer(row.commissionBps, 'merchandiseFeeBasisPoints', 10000)
    let origin: Address | null = null
    let services: ShippingService[] = []
    if (profile) {
      integrity((profile.applicationOperationId === null) === (profile.applicationHash === null))
      if (profile.applicationOperationId !== null) { v.id(profile.applicationOperationId, 'applicationOperationId'); integrity(/^[a-f0-9]{64}$/.test(profile.applicationHash!)) }
      integrity((profile.activeTermsId === null) === (profile.shippingFeeBasisPoints === null))
      if (profile.activeTermsId !== null) { v.uuid(profile.activeTermsId, 'activeTermsId'); v.integer(profile.shippingFeeBasisPoints, 'shippingFeeBasisPoints', 10000) }
      origin = profile.origin === null ? null : v.address(profile.origin)
    }
    if (serviceRows.length) {
      integrity(profile !== undefined && origin !== null && serviceRows.every(service => service.vendorId === row.id))
      const copied = v.shipping({ origin, services: serviceRows.map(service => ({ id: service.serviceId, method: service.method,
        currency: service.currency, priceMode: service.priceMode, amountMinor: service.amountMinor, freeThresholdMinor: service.freeThresholdMinor,
        countries: service.countries, ...(service.pickupLocationId === null ? {} : { pickupLocationId: service.pickupLocationId }) })) })
      services = v.ownedServices(copied, row.id)
    }
    return { vendorId: row.id, ownerUserId: row.ownerUserId, name: row.name, status: row.status, origin,
      merchandiseFeeBasisPoints: row.commissionBps, shippingFeeBasisPoints: profile?.shippingFeeBasisPoints ?? null,
      settlementPolicyRef: profile?.activeTermsId ?? null, services, createdAt: v.date(profile?.createdAt ?? row.createdAt, 'createdAt') }
  })
  if (result.settlementPolicyRef !== null) {
    const terms = await loadTerms(q, row.id, result.settlementPolicyRef)
    integrity(terms.row.merchandiseFeeBasisPoints === result.merchandiseFeeBasisPoints && terms.row.shippingFeeBasisPoints === result.shippingFeeBasisPoints)
  }
  return result
}
export async function requireConfiguration<S extends MarketplaceSettlementSchema>(q: Querier<S>, profile: VendorProfile): Promise<VendorTerms> {
  if (profile.origin === null || profile.services.length === 0 || profile.shippingFeeBasisPoints === null || profile.settlementPolicyRef === null) throw new VendorSettlementError('SELLER_UNCONFIGURED')
  const terms = await loadTerms(q, profile.vendorId, profile.settlementPolicyRef)
  if (profile.services.some(service => !terms.value.rules.some(rule => rule.currency === service.currency))) throw new VendorSettlementError('SELLER_UNCONFIGURED')
  return terms.value
}
