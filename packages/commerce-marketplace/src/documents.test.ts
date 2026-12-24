import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql, type SQL } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { pushInvoiceIssuersSchema, setInvoiceIssuerActive } from '@openprim/invoicing/issuers'
import { pushInvoiceDocumentsSchema, type InvoiceDocumentRuntime } from '@openprim/invoicing/documents'
import { getOrderFinance } from '@openprim/commerce-orders/finance'
import type { OrderActor } from '@openprim/commerce-orders'
import type { PreparePurchaseInput } from './purchase.js'
import {
  connectMarketplaceInvoiceIssuer, listMarketplaceInvoiceIssuers, selectSellerInvoiceIssuer, getSellerInvoiceSelections,
  prepareMarketplacePurchase, prepareMarketplaceSaleDocuments, prepareMarketplaceRefundDocuments,
  getMarketplaceDocument, listMarketplaceDocuments, issueMarketplaceDocument, reconcileMarketplaceDocument,
  pushMarketplaceDocumentsSchema, marketplaceDocumentsSchema, MarketplaceDocumentError, isMarketplaceDocumentError,
  type MarketplaceDocumentsSchema, type MarketplaceDocumentDependencies, type MarketplaceDocumentPolicy,
} from './documents.js'
import { setup, listing, customer, prepare as rawPrepare, pay, refund, composition, origin, attribution, admin,
  type FixtureListing, type FixturePurchase } from '../tools/settlement-fixture.mjs'

const scope = { marketplaceKey: 'independent-market' }
const ring = { activeKeyId: 'v1', keys: { v1: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) } }
const verifier = { provider: 'fixture-docs', async verify() { return { credentialRef: 'fixture-verified-account' } } }
let db: ReturnType<typeof createPgliteClient<MarketplaceDocumentsSchema>>
const serialize = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
async function readRows(query: SQL): Promise<Record<string, unknown>[]> {
  const result: unknown = await db.execute(query)
  const rows = Array.isArray(result) ? result : result && typeof result === 'object' ? (result as { rows?: unknown }).rows : undefined
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object')) throw new Error('Unexpected fixture query response')
  return rows
}
function policy(): MarketplaceDocumentPolicy {
  return { ...scope, version: 'documents-v1', rules: [{ currency: 'EUR', language: 'de', mode: 'seller', documentType: 'invoice_receipt',
    platformIssuerId: null, externalPaymentMethod: 'credit_card' }] }
}
function dependencies(): MarketplaceDocumentDependencies<MarketplaceDocumentsSchema> {
  return { purchase: composition<MarketplaceDocumentsSchema>(), policy: policy(), parties: { async readBuyerParty(tx, userId) {
    const raw: unknown = await tx.execute(sql`SELECT name,email FROM invoice_fixture_party WHERE user_id=${userId}::uuid`)
    const rows = Array.isArray(raw) ? raw : (raw as { rows?: unknown[] })?.rows
    const row = rows?.[0] as { name: string; email: string } | undefined
    return row ? { name: row.name, email: row.email } : null
  } } }
}
const credentialInput = (operationId = 'invoice-credentials') => ({ operationId, provider: 'fixture-docs', credentials: { token: 'test-only-private-token' }, currencies: ['EUR'], languages: ['de'] })
function runtime(): InvoiceDocumentRuntime {
  return { keyring: ring, provider: { name: 'fixture-docs', adapter: { async issue(_credentials, spec) {
    return { documentId: `actual-${spec.idempotencyKey}`, documentNumber: 'INVOICE-1', documentUrl: 'https://documents.example/one' }
  } } } }
}
async function seller() {
  const value = await listing(db)
  const issuer = await connectMarketplaceInvoiceIssuer(db, scope, value.actor, 'seller', ring, verifier, credentialInput())
  const selected = await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, value.actor, { operationId: 'selection-v1', issuerId: issuer.id, currency: 'EUR', language: 'de' }))
  return { ...value, issuer, selected }
}
async function buyer() {
  const actor = await customer(db)
  await db.execute(sql`INSERT INTO invoice_fixture_party(user_id,name,email) VALUES(${actor.userId}::uuid,'Original Buyer','buyer@example.test')`)
  return actor
}
function purchaseInput(listings: FixtureListing[], operationId = 'invoice-purchase'): PreparePurchaseInput {
  return { operationId, market: 'market', lines: listings.map(item => ({ variantId: item.variantId, quantity: 1 })), destinationCountry: 'DE',
    address: { ...origin, name: 'Actual Buyer' }, deliveries: listings.map(item => ({ vendorId: item.vendorId, serviceId: 'delivery' })), promotion: null, credit: null }
}
async function purchased(listings: FixtureListing[], deps = dependencies()) {
  const actor = await buyer(), input = purchaseInput(listings)
  const purchase = await db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, input, attribution))
  return { context: { config: deps.purchase, buyer: actor, purchase, listings } satisfies FixturePurchase<MarketplaceDocumentsSchema>, deps, input }
}
async function sold(listings: FixtureListing[], deps = dependencies()) {
  const value = await purchased(listings, deps)
  const context = await pay(db, value.context)
  const batch = await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, context.purchase.id))
  return { ...value, context, batch }
}
beforeAll(async () => {
  db = createPgliteClient({ schema: marketplaceDocumentsSchema })
  await setup(db); await pushInvoiceIssuersSchema(db); await pushInvoiceDocumentsSchema(db); await pushMarketplaceDocumentsSchema(db)
  await db.execute(sql`CREATE TABLE invoice_fixture_party (user_id uuid PRIMARY KEY REFERENCES settlement_fixture_customer(id), name text NOT NULL, email text NOT NULL)`)
})
beforeEach(async () => { await db.execute(sql`TRUNCATE marketplace_invoice_document, purchase_invoice_plan,
  marketplace_invoice_current, marketplace_invoice_selection, invoice_prepared_document, invoice_document, invoice_issuer_connection,
  vendor, purchase_session, "order", ledger_account, ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting,
  stock_reservation, inventory_item, promo, affiliate_welcome_grant, affiliate_program_conversion, affiliate_program_buyer_usage,
  affiliate_program_click, affiliate_program_terms, affiliate_enrollments, referral_links, referrals, fraud_events, shipment,
  outbox, product, settlement_fixture_customer, settlement_fixture_payment CASCADE`) })
afterAll(async () => { await db?.$client.close() })

describe('marketplace actual-source documents', () => {
  it('derives issuer namespaces from actual seller/admin ownership, not asserted vendor IDs', async () => {
    const a = await seller(), b = await seller(), outsider = await customer(db)
    expect((await listMarketplaceInvoiceIssuers(db, scope, a.actor, 'seller', { limit: 10 })).items.map(item => item.id)).toEqual([a.issuer.id])
    await expect(connectMarketplaceInvoiceIssuer(db, scope, outsider, 'seller', ring, verifier, credentialInput())).rejects.toBeDefined()
    await expect(connectMarketplaceInvoiceIssuer(db, scope, a.actor, 'platform', ring, verifier, credentialInput())).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_FORBIDDEN' })
    await expect(db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, { ...a.actor, vendorId: b.vendorId } as OrderActor, {
      operationId: 'foreign', issuerId: b.issuer.id, currency: 'EUR', language: 'de',
    }))).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_NOT_FOUND' })
    const platform = await connectMarketplaceInvoiceIssuer(db, scope, admin, 'platform', ring, verifier, credentialInput())
    expect((await listMarketplaceInvoiceIssuers(db, scope, admin, 'platform', { limit: 10 })).items[0]?.id).toBe(platform.id)
    expect(serialize(platform)).not.toContain('test-only-private-token')
  })

  it('keeps immutable selection replay without rewinding the current currency pointer', async () => {
    const a = await seller()
    const next = await connectMarketplaceInvoiceIssuer(db, scope, a.actor, 'seller', ring, verifier, credentialInput('credentials-v2'))
    const selected = await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'selection-v2', issuerId: next.id, currency: 'EUR', language: 'de' }))
    expect(await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'selection-v1', issuerId: a.issuer.id, currency: 'EUR', language: 'de' }))).toEqual(a.selected)
    expect(await getSellerInvoiceSelections(db, scope, a.actor)).toEqual([selected])
    await expect(db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'selection-v1', issuerId: next.id, currency: 'EUR', language: 'de' })))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_CONFLICT' })
    await expect(db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'unsupported', issuerId: next.id, currency: 'USD', language: 'en' }))).rejects.toBeDefined()
  })

  it('captures required plans atomically with the purchase and creates no invoice before paid evidence', async () => {
    const a = await seller(), b = await seller()
    const { context, deps } = await purchased([a, b])
    expect(context.purchase.totalMinor).toBe(2618n)
    await expect(db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, context.purchase.id))).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_NOT_PAID' })
    expect((await readRows(sql`SELECT id FROM invoice_prepared_document`)).length).toBe(0)
    const counts = await readRows(sql`SELECT count(*)::integer AS n FROM purchase_invoice_plan WHERE purchase_id=${context.purchase.id}::uuid`)
    expect(counts[0]?.n).toBe(2)
  })

  it('rolls back original order/stock claims when an issuer or buyer party is unavailable', async () => {
    const a = await listing(db), actor = await buyer(), deps = dependencies()
    await expect(db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput([a]), attribution)))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_UNCONFIGURED' })
    expect((await readRows(sql`SELECT id FROM "order"`)).length).toBe(0)
    expect((await readRows(sql`SELECT id FROM stock_reservation`)).length).toBe(0)
    const configured = await seller()
    await db.execute(sql`DELETE FROM invoice_fixture_party WHERE user_id=${actor.userId}::uuid`)
    await expect(db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput([configured]), attribution))).rejects.toBeDefined()
    expect((await readRows(sql`SELECT id FROM "order"`)).length).toBe(0)
  })

  it('does not retroactively attach current issuer data to a previously paid unplanned purchase', async () => {
    const a = await seller(), actor = await buyer(), deps = dependencies()
    const paid = await pay(db, await rawPrepare(db, [a], actor, deps.purchase))
    await expect(db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, paid.purchase.id)))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_UNCONFIGURED' })
    expect((await readRows(sql`SELECT id FROM purchase_invoice_plan`)).length).toBe(0)
  })

  it('preserves original issuer and customer details after quote despite configuration and profile changes', async () => {
    const a = await seller(), value = await purchased([a])
    const replacement = await connectMarketplaceInvoiceIssuer(db, scope, a.actor, 'seller', ring, verifier, credentialInput('new'))
    await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'new', issuerId: replacement.id, currency: 'EUR', language: 'de' }))
    await db.execute(sql`UPDATE invoice_fixture_party SET name='Changed Buyer' WHERE user_id=${value.context.buyer.userId}::uuid`)
    value.deps.policy.version = 'changed-config'
    expect(await db.transaction(tx => prepareMarketplacePurchase(tx, value.deps, value.context.buyer, value.input, attribution))).toEqual(value.context.purchase)
    const paid = await pay(db, value.context)
    const batch = await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, value.deps, paid.purchase.id))
    expect(batch.items[0]?.document.issuerId).toBe(a.issuer.id)
    const rt = runtime(), issue = vi.fn(rt.provider.adapter.issue)
    rt.provider.adapter = { async issue(credentials, document) { expect(document.customer.name).toBe('Original Buyer'); return issue(credentials, document) } }
    expect((await issueMarketplaceDocument(db, value.deps, admin, rt, batch.items[0]!.id)).document.document.state).toBe('issued')
    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('uses actual buyer gross and tax for each seller slice, never seller net earnings', async () => {
    const a = await seller(), b = await seller(), { context, deps, batch } = await sold([a, b])
    expect(batch.items).toHaveLength(2)
    expect(batch.items.map(item => item.document.totalMinor)).toEqual([1309n, 1309n])
    const finance = await getOrderFinance(db, admin, context.purchase.orderId)
    expect(finance!.items.reduce((sum, item) => sum + item.vendorShareMinor, 0n)).toBe(1800n)
    expect(batch.items.reduce((sum, item) => sum + item.document.totalMinor, 0n)).toBe(2618n)
    expect(await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, context.purchase.id))).toEqual(batch)
    expect((await readRows(sql`SELECT sum(tax_minor)::text AS n FROM invoice_prepared_document`))[0]?.n).toBe('418')
  })

  it('supports explicit platform-issued mode with the same conserved order and no seller-side visibility', async () => {
    const a = await listing(db), b = await listing(db)
    const platform = await connectMarketplaceInvoiceIssuer(db, scope, admin, 'platform', ring, verifier, credentialInput())
    const deps = dependencies(); deps.policy.rules = [{ ...deps.policy.rules[0]!, mode: 'platform', platformIssuerId: platform.id }]
    const { context, batch } = await sold([a, b], deps)
    expect(batch.items).toHaveLength(1)
    expect(batch.items[0]).toMatchObject({ vendorId: null, document: { issuerId: platform.id, totalMinor: 2618n } })
    expect(await getMarketplaceDocument(db, scope, a.actor, batch.items[0]!.id)).toBeNull()
    expect(await getMarketplaceDocument(db, scope, context.buyer, batch.items[0]!.id)).toEqual(batch.items[0])
  })

  it('filters every seller/buyer/admin document view and excludes internal namespaces and party data', async () => {
    const a = await seller(), b = await seller(), { context, batch } = await sold([a, b]), outside = await customer(db)
    const mine = batch.items.find(item => item.vendorId === a.vendorId)!, other = batch.items.find(item => item.vendorId === b.vendorId)!
    expect(await getMarketplaceDocument(db, scope, a.actor, mine.id)).toEqual(mine)
    expect(await getMarketplaceDocument(db, scope, a.actor, other.id)).toBeNull()
    expect(await getMarketplaceDocument(db, scope, outside, mine.id)).toBeNull()
    expect(await getMarketplaceDocument(db, { marketplaceKey: 'foreign' }, admin, mine.id)).toBeNull()
    const page = await listMarketplaceDocuments(db, scope, context.buyer, { limit: 1, purchaseId: context.purchase.id })
    const next = await listMarketplaceDocuments(db, scope, context.buyer, { limit: 1, cursor: page.nextCursor!, purchaseId: context.purchase.id })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set(batch.items.map(item => item.id)))
    expect((await listMarketplaceDocuments(db, scope, a.actor, { limit: 10 })).items).toEqual([mine])
    expect(serialize(batch)).not.toContain('test-only-private-token')
    expect(serialize(batch)).not.toContain('buyer@example.test')
    expect(mine.document).not.toHaveProperty('ownerRef')
  })

  it('prepares only actual executed refund notes against the original issued seller document', async () => {
    const a = await seller(), b = await seller(), { context, deps, batch } = await sold([a, b])
    for (const item of batch.items) await issueMarketplaceDocument(db, deps, admin, runtime(), item.id)
    const returned = await refund(db, context, a.vendorId)
    const notes = await db.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, context.purchase.id, returned.id))
    expect(notes.items).toHaveLength(1)
    const original = batch.items.find(item => item.vendorId === a.vendorId)!
    expect(notes.items[0]).toMatchObject({ vendorId: a.vendorId, refundId: returned.id,
      document: { documentType: 'credit_note', issuerId: a.issuer.id, originalDocumentId: original.id, totalMinor: 1309n } })
    expect(await db.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, context.purchase.id, returned.id))).toEqual(notes)
    expect((await issueMarketplaceDocument(db, deps, admin, runtime(), notes.items[0]!.id)).document.document.state).toBe('issued')
    await expect(db.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, context.purchase.id, crypto.randomUUID()))).rejects.toBeDefined()
    expect(await getMarketplaceDocument(db, scope, b.actor, notes.items[0]!.id)).toBeNull()
  })

  it('holds missing-original and unrepresentable refund tax instead of fabricating an exempt credit note', async () => {
    const a = await seller(), { context, deps, batch } = await sold([a])
    const returned = await refund(db, context, a.vendorId, 'partial-four', 4n)
    await expect(db.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, context.purchase.id, returned.id))).rejects.toBeDefined()
    await issueMarketplaceDocument(db, deps, admin, runtime(), batch.items[0]!.id)
    await expect(db.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, context.purchase.id, returned.id)))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_UNREPRESENTABLE' })
    expect((await readRows(sql`SELECT id FROM invoice_prepared_document WHERE document_type='credit_note'`)).length).toBe(0)
  })

  it('retains uncertain issuance and reads only the original issuer after selection rotation', async () => {
    const a = await seller(), { deps, batch } = await sold([a]), saved = batch.items[0]!, rt = runtime()
    let originalKey = ''
    const issue = vi.fn(async (_credentials: unknown, document: { idempotencyKey: string }) => { originalKey = document.idempotencyKey; throw new Error('private provider response lost') })
    rt.provider.adapter = { issue }
    expect((await issueMarketplaceDocument(db, deps, admin, rt, saved.id)).document.document.state).toBe('reconciliation_required')
    const replacement = await connectMarketplaceInvoiceIssuer(db, scope, a.actor, 'seller', ring, verifier, credentialInput('replacement'))
    await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'replacement', issuerId: replacement.id, currency: 'EUR', language: 'de' }))
    await db.transaction(tx => setInvoiceIssuerActive(tx, { ownerRef: a.issuer.ownerRef }, a.issuer.id, false))
    rt.provider.reader = { async read(_credentials, request) { expect(request.idempotencyKey).toBe(originalKey); return {
      status: 'found', ...request, result: { documentId: 'recovered-original', documentNumber: 'ORIGINAL-1', documentUrl: 'https://documents.example/original' },
    } } }
    expect((await reconcileMarketplaceDocument(db, deps, admin, rt, saved.id)).document.state).toBe('issued')
    expect(issue).toHaveBeenCalledTimes(1)
    await expect(issueMarketplaceDocument(db, deps, a.actor, rt, saved.id)).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_FORBIDDEN' })
  })

  it('refuses an original sale whose per-unit tax cannot be represented in the required document before payment', async () => {
    const a = await seller(), actor = await buyer(), deps = dependencies(), input = purchaseInput([a])
    await db.execute(sql`UPDATE variant_price SET amount=3 WHERE variant_id=${a.variantId}::uuid`)
    input.lines[0]!.quantity = 2
    await expect(db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, input, attribution)))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_UNREPRESENTABLE' })
    expect(await readRows(sql`SELECT id FROM "order"`)).toHaveLength(0)
    expect(await readRows(sql`SELECT id FROM stock_reservation`)).toHaveLength(0)
    expect(await readRows(sql`SELECT id FROM purchase_invoice_plan`)).toHaveLength(0)
  })

  it('rejects a changed stored original party before any provider effect', async () => {
    const a = await seller(), { deps, context, batch } = await sold([a])
    await db.execute(sql`UPDATE purchase_invoice_plan SET customer_name='Altered saved party' WHERE purchase_id=${context.purchase.id}::uuid`)
    const rt = runtime(), issue = vi.fn(rt.provider.adapter.issue)
    rt.provider.adapter.issue = issue
    await expect(issueMarketplaceDocument(db, deps, admin, rt, batch.items[0]!.id))
      .rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_INTEGRITY' })
    expect(issue).not.toHaveBeenCalled()
  })

  it('rolls back a complete purchase when its mandatory plan record fails', async () => {
    const a = await seller(), actor = await buyer(), deps = dependencies()
    await db.execute(sql`CREATE FUNCTION reject_invoice_plan() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_invoice_plan BEFORE INSERT ON purchase_invoice_plan FOR EACH ROW EXECUTE FUNCTION reject_invoice_plan()`)
    try {
      await expect(db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput([a]), attribution))).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_INTEGRITY' })
      expect((await readRows(sql`SELECT id FROM "order"`)).length).toBe(0)
      expect((await readRows(sql`SELECT id FROM stock_reservation`)).length).toBe(0)
    } finally { await db.execute(sql`DROP TRIGGER reject_invoice_plan ON purchase_invoice_plan`); await db.execute(sql`DROP FUNCTION reject_invoice_plan()`) }
    expect((await db.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput([a]), attribution))).state).toBe('ready')
  })

  it('rolls back generic prepared documents when their source mapping cannot be recorded', async () => {
    const a = await seller(), value = await purchased([a]), paid = await pay(db, value.context)
    await db.execute(sql`CREATE FUNCTION reject_invoice_mapping() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_invoice_mapping BEFORE INSERT ON marketplace_invoice_document FOR EACH ROW EXECUTE FUNCTION reject_invoice_mapping()`)
    try {
      await expect(db.transaction(tx => prepareMarketplaceSaleDocuments(tx, value.deps, paid.purchase.id))).rejects.toMatchObject({ code: 'MARKETPLACE_DOCUMENT_INTEGRITY' })
      expect((await readRows(sql`SELECT id FROM invoice_prepared_document`)).length).toBe(0)
    } finally { await db.execute(sql`DROP TRIGGER reject_invoice_mapping ON marketplace_invoice_document`); await db.execute(sql`DROP FUNCTION reject_invoice_mapping()`) }
    expect((await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, value.deps, paid.purchase.id))).items).toHaveLength(1)
  })

  it('preserves original plan/document links through migration and requires native transaction capabilities', async () => {
    const a = await seller(), { context, deps, batch } = await sold([a])
    await pushMarketplaceDocumentsSchema(db); await pushMarketplaceDocumentsSchema(db)
    expect(await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, context.purchase.id))).toEqual(batch)
    await expect(selectSellerInvoiceIssuer(db as unknown as PostgresTransaction<MarketplaceDocumentsSchema>, scope, a.actor,
      { operationId: 'forged', issuerId: a.issuer.id, currency: 'EUR', language: 'de' })).rejects.toSatisfy(isTransactionCapabilityError)
    const error = new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_INVALID_INPUT', 'input')
    expect(isMarketplaceDocumentError(error)).toBe(true)
    expect(isMarketplaceDocumentError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isMarketplaceDocumentError(null)).toBe(false)
  })
})
