import { and, count, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { order } from '@openprim/commerce-orders'
import { canonicalizeEmail } from '@openprim/affiliate/fraud'
import { programClick } from '@openprim/commerce-marketplace/programs'
import { programConversion, type ProgramFraudHostStore, type ProgramRewardPolicy } from '@openprim/commerce-marketplace/conversions'
import { referralLinksTable } from '@openprim/affiliate/schema'
import type { WelcomeDependencies, ReferralWelcomePolicy } from '@openprim/commerce-marketplace/welcome'
import type { PurchaseComposition } from '@openprim/commerce-marketplace/purchase'
import { createMarketplaceVendorReader } from '@openprim/commerce-marketplace/settlement'
import type { MarketplaceDocumentDependencies } from '@openprim/commerce-marketplace/documents'
import { customer, registration, card, type BlueprintSchema } from './schema.js'

export type BlueprintDb = TransactionalDatabase<BlueprintSchema>
export async function databaseTime(q: Querier<BlueprintSchema>): Promise<Date> {
  const [row] = await q.select({ millis: sql<string>`floor(extract(epoch FROM clock_timestamp()) * 1000)::text` }).from(sql`(SELECT 1) AS clock_probe`)
  if (typeof row?.millis !== 'string' || !/^[0-9]{1,16}$/.test(row.millis)) throw new Error('FIXTURE_DATABASE_TIME')
  const millis = Number(row.millis), at = new Date(millis)
  if (!Number.isSafeInteger(millis) || !Number.isFinite(at.getTime())) throw new Error('FIXTURE_DATABASE_TIME')
  return at
}
export async function addCustomer(db: BlueprintDb, name: string, proof: { receiptId: string | null; visitorRef: string } | null = null): Promise<string> {
  const id = crypto.randomUUID(), createdAt = await databaseTime(db), email = `${id}@customer.example`
  await db.transaction(async tx => {
    await tx.insert(customer).values({ id, name, email, createdAt, status: 'active', isMember: false,
      phoneIndex: `verified-${id}`, emailIndex: canonicalizeEmail(email), visitorRef: proof?.visitorRef ?? `visitor_${id}` })
    await tx.insert(registration).values({ userId: id, eventId: `registration_${id}`, createdAt,
      receiptId: proof?.receiptId ?? null, visitorRef: proof?.visitorRef ?? null, botScore: 95 })
    await tx.insert(card).values({ userId: id, fingerprint: `card_${id}` })
  })
  return id
}
/** What the fraud checks ask. The checks themselves are in `@openprim/affiliate`. */
export function fraudHost(tx: PostgresTransaction<BlueprintSchema>): ProgramFraudHostStore {
  return {
    async users(ids) {
      const found = await tx.select().from(customer).where(inArray(customer.id, ids))
      const cards = await tx.select().from(card).where(inArray(card.userId, ids))
      return found.map(({ id, phoneIndex, emailIndex, visitorRef }) => ({
        id, phoneIndex, emailIndex, visitorRef, cardFingerprints: cards.filter(row => row.userId === id).map(row => row.fingerprint),
      }))
    },
    async userIdsWithEmail(email) {
      return (await tx.select({ id: customer.id }).from(customer).where(eq(customer.emailIndex, email))).map(row => row.id)
    },
    async userIdsWithCard(fingerprint) {
      return (await tx.select({ id: card.userId }).from(card).where(eq(card.fingerprint, fingerprint))).map(row => row.id)
    },
    async signupsByDomain(domain, hours) {
      const [row] = await tx.select({ n: count() }).from(customer).where(and(
        sql`split_part(${customer.emailIndex}, '@', 2) = ${domain}`,
        gte(customer.createdAt, sql`clock_timestamp() - ${hours} * interval '1 hour'`)))
      return row?.n ?? 0
    },
    async purchasedAt(id) { return (await tx.select({ at: order.createdAt }).from(order).where(eq(order.id, id)))[0]?.at ?? null },
    async linkStats(userId, days) {
      const [clicks] = await tx.select({ n: count() }).from(programClick).innerJoin(referralLinksTable, eq(referralLinksTable.id, programClick.linkId))
        .where(and(eq(referralLinksTable.ownerUserId, userId), gte(programClick.createdAt, sql`current_date - ${days} * interval '1 day'`), lt(programClick.createdAt, sql`current_date`)))
      const [conversions] = await tx.select({ n: count() }).from(programConversion).where(and(eq(programConversion.beneficiaryUserId, userId),
        gte(programConversion.createdAt, sql`current_date - ${days} * interval '1 day'`), lt(programConversion.createdAt, sql`current_date`)))
      return { clicks: clicks?.n ?? 0, conversions: conversions?.n ?? 0 }
    },
  }
}
export const referralReward: ProgramRewardPolicy = {
  programKey: 'friends', version: 'friends-v1', kind: 'referral', currency: 'USD', attributionModel: 'last-click',
  firstPurchaseOnly: true, maxOrdersPerBuyer: 1, earningWindowSeconds: 86400,
  accountPurpose: 'referral-credit', accountKind: 'credit', maturityAnchor: 'paid', holdSeconds: 0,
  withdrawalAnchor: 'never', withdrawalDelaySeconds: 0,
}
export const affiliateReward: ProgramRewardPolicy = {
  ...referralReward, programKey: 'partners', version: 'partners-v1', kind: 'affiliate',
  firstPurchaseOnly: false, maxOrdersPerBuyer: 5, accountPurpose: 'affiliate-earnings', accountKind: 'cash', withdrawalAnchor: 'confirmed',
}
export const welcomePolicy: ReferralWelcomePolicy = {
  programKey: 'friends', version: 'welcome-v1', currency: 'USD', amountMinor: 100n,
  validForSeconds: 86400, signupWindowSeconds: 3600, attributionModel: 'last-click', reward: referralReward,
}
export const welcomeSource: WelcomeDependencies<BlueprintSchema> = {
  fraudHost,
  fraudConfig: {},
  source: { async readSignup(tx, userId) {
    const [user] = await tx.select().from(customer).where(eq(customer.id, userId)).for('update')
    if (!user) return null
    const [event] = await tx.select().from(registration).where(eq(registration.userId, userId)).for('update')
    if (!event) return null
    return { userId, signupEventId: event.eventId, createdAt: event.createdAt, receiptId: event.receiptId,
      visitorRef: event.visitorRef, email: user.email, phone: user.phoneIndex, cfBotScore: event.botScore }
  } },
}
export function purchaseComposition(): PurchaseComposition<BlueprintSchema> {
  return {
    customers: { async lockCustomer(tx, userId) {
      const [row] = await tx.select().from(customer).where(eq(customer.id, userId)).for('update')
      return row ? { userId: row.id, status: row.status, isMember: row.isMember } : null
    } },
    vendors: createMarketplaceVendorReader<BlueprintSchema>(),
    tax: { async resolve(_tx, input) {
      const basisPoints = input.destinationCountry === 'US' && input.currency === 'USD' ? 1000
        : input.destinationCountry === 'DE' && input.currency === 'EUR' ? 2000 : null
      if (basisPoints === null) throw new Error('FIXTURE_UNSUPPORTED_TAX_CONFIGURATION')
      return { rate: { basisPoints, jurisdiction: `fixture-${input.destinationCountry}`, ruleRef: 'configured-test-rule-v1' }, collector: 'platform' }
    } },
    markets: [
      { key: 'us-fixture', version: 'market-v1', currency: 'USD', priceMode: 'exclusive', destinationCountries: ['US'], holdSeconds: 900,
        provider: 'fixture', creditPurposes: ['referral-credit'], programKeys: ['friends', 'partners'] },
      { key: 'eu-fixture', version: 'market-v1', currency: 'EUR', priceMode: 'inclusive', destinationCountries: ['DE'], holdSeconds: 900,
        provider: 'fixture', creditPurposes: [], programKeys: [] },
    ],
    programs: [
      { programKey: 'friends', source: 'signup', budgetBasisPoints: 4500, policy: referralReward },
      { programKey: 'partners', source: 'receipt', budgetBasisPoints: 4500, policy: affiliateReward },
    ],
    commission: { resolve(input) {
      if ((input.context.programKey === 'friends' && input.context.policyVersion === 'friends-v1')
        || (input.context.programKey === 'partners' && input.context.policyVersion === 'partners-v1')) return input.amountPaidMinor * 5n / 100n
      throw new Error('FIXTURE_UNKNOWN_COMMISSION_POLICY')
    } }, fraudHost, fraudConfig: {},
  }
}
export function documentDependencies(): MarketplaceDocumentDependencies<BlueprintSchema> {
  return { purchase: purchaseComposition(), policy: { marketplaceKey: 'independent', version: 'documents-v1', rules: [
    { currency: 'USD', language: 'en', mode: 'seller', documentType: 'invoice_receipt', platformIssuerId: null, externalPaymentMethod: 'credit_card' },
    { currency: 'EUR', language: 'de', mode: 'seller', documentType: 'invoice_receipt', platformIssuerId: null, externalPaymentMethod: 'credit_card' },
  ] }, parties: { async readBuyerParty(tx, id) {
    const [row] = await tx.select().from(customer).where(eq(customer.id, id)).limit(1)
    return row ? { name: row.name, email: row.email } : null
  } } }
}
