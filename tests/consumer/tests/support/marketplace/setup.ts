import { eq } from 'drizzle-orm'
import { startNativeProofDatabase } from '../../../../../tools/native-financial-proof-db.mjs'
import { applySeller, configureSellerShipping, configureSellerTerms, reviewSeller } from '@openprim/commerce-marketplace/settlement'
import { createVendorListing } from '@openprim/commerce-marketplace/listings'
import { connectMarketplaceInvoiceIssuer, selectSellerInvoiceIssuer } from '@openprim/commerce-marketplace/documents'
import { createProgramLink, enrollAffiliate, recordProgramClick, type ProgramLink } from '@openprim/commerce-marketplace/programs'
import { issueReferralWelcome } from '@openprim/commerce-marketplace/welcome'
import type { PreparePurchaseInput } from '@openprim/commerce-marketplace/purchase'
import type { Actor } from '@openprim/util/actor'
import { blueprintSchema, customer, invoiceAccount } from './schema.js'
import { prepareDatabase } from './migrate.js'
import { addCustomer, documentDependencies, welcomePolicy, welcomeSource, type BlueprintDb } from './source.js'
import { createProviders } from './providers.js'

/** Somebody who is signed in and has no permissions. */
export const person = (userId: string): Actor => ({ userId, capabilities: [] })

export async function protectedClick(db: BlueprintDb, link: ProgramLink, visitorRef: string, operationId: string): Promise<string> {
  const result = await db.transaction(tx => recordProgramClick(tx, { code: link.code, visitorRef, operationId, windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/story', userAgent: 'IndependentBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US', 'DE'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  if (!result.accepted) throw new Error(`FIXTURE_CLICK_REFUSED:${result.codes.join(',')}`)
  return result.receiptId
}
export async function setupMarketplace() {
  const harness = await startNativeProofDatabase(blueprintSchema, prepareDatabase)
  const { db } = harness
  try {
    const adminId = await addCustomer(db, 'Administrator'), ownerA = await addCustomer(db, 'Seller A'), ownerB = await addCustomer(db, 'Seller B')
    const referrer = await addCustomer(db, 'Customer referrer'), affiliate = await addCustomer(db, 'Affiliate publisher'), outsider = await addCustomer(db, 'Unrelated customer')
    const admin: Actor = { userId: adminId, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, providers = createProviders(db), documents = documentDependencies()
    const createSeller = async (userId: string, suffix: string, prices: Array<{ usd: bigint; eur: bigint }>) => {
      const actor = person(userId)
      const profile = await db.transaction(tx => applySeller(tx, actor, { operationId: 'application', name: `Seller ${suffix}` }))
      await db.transaction(tx => configureSellerTerms(tx, admin, { vendorId: profile.vendorId, operationId: 'initial-terms',
        merchandiseFeeBasisPoints: 2000, shippingFeeBasisPoints: 0,
        rules: ['USD', 'EUR'].map(currency => ({ currency, holdSeconds: 0, withdrawalAnchor: 'confirmed' as const, withdrawalDelaySeconds: 0, minimumPayoutMinor: 10n })) }))
      await db.transaction(tx => configureSellerShipping(tx, actor, {
        origin: { name: `Seller ${suffix}`, line1: '10 Origin Road', city: 'Origin City', postalCode: '10000', country: 'US' },
        services: [
          { id: 'us-standard', method: 'delivery', currency: 'USD', priceMode: 'exclusive', amountMinor: suffix === 'A' ? 100n : 0n, freeThresholdMinor: null, countries: ['US'] },
          { id: 'eu-standard', method: 'delivery', currency: 'EUR', priceMode: 'inclusive', amountMinor: suffix === 'A' ? 120n : 0n, freeThresholdMinor: null, countries: ['DE'] },
        ],
      }))
      await db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Fixture verification complete' }))
      const listing = await db.transaction(tx => createVendorListing(tx, actor, {
        product: { kind: 'physical', slug: `seller-${suffix.toLowerCase()}-product`, title: `Original product ${suffix}`, description: 'Independent catalog source', status: 'active', tags: [], media: [] },
        variants: prices.map((amount, index) => ({ sku: `SKU-${suffix}-${index}`, status: 'active', attributes: { size: index ? 'large' : 'standard' }, quantityTotal: 20,
          prices: [{ currency: 'USD', amount: amount.usd, priceMode: 'exclusive' }, { currency: 'EUR', amount: amount.eur, priceMode: 'inclusive' }] })),
      }))
      const credential = crypto.randomUUID()
      await db.insert(invoiceAccount).values({ key: credential, identity: `issuer_${crypto.randomUUID()}` })
      const issuer = await connectMarketplaceInvoiceIssuer(db, documents.policy, actor, 'seller', providers.keyring, providers.verifier,
        { operationId: 'issuer', provider: providers.verifier.provider, credentials: { key: credential }, currencies: ['USD', 'EUR'], languages: ['en', 'de'] })
      for (const [currency, language] of [['USD', 'en'], ['EUR', 'de']] as const) {
        await db.transaction(tx => selectSellerInvoiceIssuer(tx, documents.policy, actor, { operationId: `select-${currency}`, issuerId: issuer.id, currency, language }))
      }
      const selected = listing.product.variants.find(item => item.sku === `SKU-${suffix}-0`)
      if (!selected) throw new Error('FIXTURE_MISSING_CREATED_VARIANT')
      return { actor, vendorId: profile.vendorId, listing, selected, issuer, credential }
    }
    const sellerA = await createSeller(ownerA, 'A', [{ usd: 1000n, eur: 1200n }, { usd: 1500n, eur: 1800n }]), sellerB = await createSeller(ownerB, 'B', [{ usd: 500n, eur: 600n }])
    const enrollment = await db.transaction(tx => enrollAffiliate(tx, person(affiliate), { accepted: true, termsVersion: 'terms-v1' }))
    const referralLink = await db.transaction(tx => createProgramLink(tx, person(referrer), { operationId: 'invite', programKey: 'friends', kind: 'referral', targetPath: '/catalog' }))
    const partnerLink = await db.transaction(tx => createProgramLink(tx, person(affiliate), { operationId: 'partner', programKey: 'partners', kind: 'affiliate', targetPath: '/catalog' }))
    const visitorRef = `authenticated_visitor_${crypto.randomUUID()}`
    const referralReceipt = await protectedClick(db, referralLink, visitorRef, 'original-referral-click')
    const buyer = await addCustomer(db, 'New customer', { receiptId: referralReceipt, visitorRef })
    const welcome = await db.transaction(tx => issueReferralWelcome(tx, welcomeSource, person(buyer), { userId: buyer, policy: welcomePolicy }))
    const partnerReceipt = await protectedClick(db, partnerLink, visitorRef, 'original-partner-click')
    const attribution = { visitorRef, receipts: [{ programKey: 'partners', receiptId: partnerReceipt }] }
    const input = (operationId: string, market: 'us-fixture' | 'eu-fixture' = 'us-fixture'): PreparePurchaseInput => ({
      operationId, market, lines: [{ variantId: sellerA.selected.id, quantity: 1 }, { variantId: sellerB.selected.id, quantity: 1 }],
      destinationCountry: market === 'us-fixture' ? 'US' : 'DE',
      address: { name: 'Receiving customer', line1: '20 Destination Road', city: 'Destination City', postalCode: '20000', country: market === 'us-fixture' ? 'US' : 'DE' },
      deliveries: [sellerA, sellerB].map(seller => ({ vendorId: seller.vendorId, serviceId: market === 'us-fixture' ? 'us-standard' : 'eu-standard' })),
      promotion: null, credit: null,
    })
    const visitorFor = async (userId: string) => {
      const [row] = await db.select({ visitorRef: customer.visitorRef }).from(customer).where(eq(customer.id, userId)).limit(1)
      if (!row?.visitorRef) throw new Error('FIXTURE_MISSING_VISITOR')
      return { visitorRef: row.visitorRef, receipts: [] }
    }
    return { ...harness, documents, providers, admin, referrer, affiliate, outsider, buyer,
      sellerA, sellerB, welcome, enrollment, referralLink, partnerLink, attribution, input, visitorFor }
  } catch (error) { await harness.stop(); throw error }
}
export type MarketplaceFixture = Awaited<ReturnType<typeof setupMarketplace>>
