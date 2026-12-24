import { eq, sql } from 'drizzle-orm'
import type { Querier, PostgresTransaction } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { managesVendors } from './authz.js'
import {
  CommissionRateError,
  VendorAuthorizationError,
  VendorNotFoundError,
  VendorTermsError,
} from './errors.js'
import { vendor, type MarketplaceDbSchema } from './schema.js'
import { UUID_RE } from './types.js'

export async function resolveCommissionRate(
  q: Querier<MarketplaceDbSchema>,
  vendorId: string,
): Promise<number> {
  if (!UUID_RE.test(vendorId)) throw new VendorNotFoundError({ vendorId })

  const [row] = await q.select({ commissionBps: vendor.commissionBps }).from(vendor).where(eq(vendor.id, vendorId)).limit(1)
  if (!row) throw new VendorNotFoundError({ vendorId })
  return row.commissionBps
}

function firstRow(result: unknown): Record<string, unknown> | undefined {
  return ((Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows) ?? [])[0] as Record<string, unknown> | undefined
}

/** The settlement tables are optional, so a shop may not have them. */
async function rateInTerms<S extends MarketplaceDbSchema>(tx: PostgresTransaction<S>, vendorId: string): Promise<number | undefined> {
  const tables = firstRow(await tx.execute(sql`SELECT to_regclass('seller_profile') IS NOT NULL AS installed`))
  if (tables?.installed !== true) return undefined
  const terms = firstRow(await tx.execute(sql`
    SELECT terms.merchandise_fee_bps AS bps
    FROM seller_profile profile JOIN seller_terms terms ON terms.id = profile.active_terms_id
    WHERE profile.vendor_id = ${vendorId}::uuid
  `))
  return terms === undefined ? undefined : Number(terms.bps)
}

/** For a vendor without settlement terms. With terms it throws `VendorTermsError`, unless `bps` is the rate in them. */
export async function setVendorCommissionRate<S extends MarketplaceDbSchema>(
  tx: PostgresTransaction<S>,
  actor: Actor,
  vendorId: string,
  bps: number,
): Promise<void> {
  if (!managesVendors(actor)) throw new VendorAuthorizationError()
  // bps lands in an integer() column — reject fractional/NaN before it truncates silently.
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new CommissionRateError({ bps })
  if (!UUID_RE.test(vendorId)) throw new VendorNotFoundError({ vendorId })

  const [row] = await tx.select({ id: vendor.id }).from(vendor).where(eq(vendor.id, vendorId)).limit(1).for('update')
  if (!row) throw new VendorNotFoundError({ vendorId })
  if (((await rateInTerms(tx, vendorId)) ?? bps) !== bps) throw new VendorTermsError({ vendorId })
  await saveCommissionRate(tx, vendorId, bps)
}

export async function saveCommissionRate<S extends MarketplaceDbSchema>(tx: PostgresTransaction<S>, vendorId: string, bps: number): Promise<void> {
  await tx
    .update(vendor)
    .set({ commissionBps: bps, updatedAt: new Date() })
    .where(eq(vendor.id, vendorId))
}
