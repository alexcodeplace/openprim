import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { pglite } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { connectInvoiceIssuer, setInvoiceIssuerActive, pushSchema } from './issuers.js'
import type { InvoiceProvider } from './port.js'
import {
  prepareInvoiceDocument, getInvoiceDocument, listInvoiceDocuments, issuePreparedInvoiceDocument,
  reconcilePreparedInvoiceDocument, pushSchema as pushDocuments, invoiceDocumentsSchema, preparedInvoiceDocument,
  InvoiceDocumentError, isInvoiceDocumentError,
  type PrepareInvoiceDocumentInput, type InvoiceDocumentRuntime,
} from './documents.js'

const owner = { ownerRef: 'issuer-owner' }, foreign = { ownerRef: 'other-owner' }
const serialized = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
const keyring = { activeKeyId: 'one', keys: { one: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) } }
let db: ReturnType<typeof pglite<typeof invoiceDocumentsSchema>>
let issuerId: string
const result = (key: string) => ({ documentId: `doc-${key}`, documentNumber: 'INV-001', documentUrl: 'https://documents.example/invoice/one' })
function input(sourceId = 'paid-source-one'): PrepareInvoiceDocumentInput {
  return { issuerId, sourceType: 'paid_order', sourceId, originalDocumentId: null, expectedTotalMinor: 2200n,
    document: { docType: 'invoice_receipt', currency: 'USD', lang: 'en', customer: { name: 'Actual Buyer', email: 'buyer@example.test' },
      lineItems: [{ description: 'Original item', qty: 2, unitAmountMinor: 1100n, taxTreatment: 'inclusive', vatRateBasisPoints: 1000 }],
      payments: [{ method: 'credit_card', amountMinor: 2200n, date: '2026-09-24', currency: 'USD', reference: 'actual-payment-reference' }] } }
}
function runtime(): InvoiceDocumentRuntime {
  return { keyring, provider: { name: 'fixture', adapter: { async issue(_credentials, spec) { return result(spec.idempotencyKey) } } } }
}
const prepare = (value = input()) => db.transaction(tx => prepareInvoiceDocument(tx, owner, value))
beforeAll(async () => { db = pglite(invoiceDocumentsSchema); await pushSchema(db); await pushDocuments(db) })
beforeEach(async () => {
  await db.execute(sql`TRUNCATE invoice_prepared_payment, invoice_prepared_line, invoice_prepared_document, invoice_document, invoice_issuer_connection CASCADE`)
  issuerId = (await connectInvoiceIssuer(db, owner, keyring, { provider: 'fixture', async verify() { return { credentialRef: 'verified-example-account' } } },
    { operationId: 'original-credentials', provider: 'fixture', credentials: { user: 'example', token: 'credential-fixture' }, currencies: ['USD'], languages: ['en'] })).id
})
afterAll(async () => { await db?.$client.close() })

describe('bound issuer documents', () => {
  it('prepares the original owner/source/type content once before any provider effect', async () => {
    const saved = await prepare()
    expect(saved).toMatchObject({ ownerRef: owner.ownerRef, issuerId, sourceType: 'paid_order', sourceId: 'paid-source-one',
      documentType: 'invoice_receipt', currency: 'USD', language: 'en', totalMinor: 2200n, state: 'prepared', result: null })
    expect(await prepare()).toEqual(saved)
    expect(await getInvoiceDocument(db, foreign, saved.id)).toBeNull()
    expect(await getInvoiceDocument(db, owner, saved.id)).toEqual(saved)
    expect(serialized(saved)).not.toContain('credential-fixture')
    expect(saved).not.toHaveProperty('customer')
    await expect(prepare({ ...input(), expectedTotalMinor: 2201n })).rejects.toBeDefined()
  })

  it('rejects changed source content and rotated issuer for the same original source', async () => {
    const saved = await prepare()
    const changed = input(); changed.document.customer.name = 'Another Buyer'
    await expect(prepare(changed)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_CONFLICT' })
    const newIssuer = await connectInvoiceIssuer(db, owner, keyring, { provider: 'fixture', async verify() { return { credentialRef: 'second' } } },
      { operationId: 'second', provider: 'fixture', credentials: { token: 'new-value' }, currencies: ['USD'], languages: ['en'] })
    await expect(prepare({ ...input(), issuerId: newIssuer.id })).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_CONFLICT' })
    expect(await prepare()).toEqual(saved)
  })

  it('copies all source document values before any awaited storage work', async () => {
    const source = input()
    const saved = await db.transaction(tx => {
      const pending = prepareInvoiceDocument(tx, owner, source)
      source.document.customer.name = 'mutated'
      source.document.lineItems[0]!.unitAmountMinor = 1n
      return pending
    })
    const adapter: InvoiceProvider = { async issue(credentials, spec) {
      expect(credentials).toEqual({ token: 'credential-fixture', user: 'example' })
      expect(spec.customer.name).toBe('Actual Buyer')
      expect(spec.lineItems[0]?.unitAmountMinor).toBe(1100n)
      return result(spec.idempotencyKey)
    } }
    expect((await issuePreparedInvoiceDocument(db, owner, { keyring, provider: { name: 'fixture', adapter } }, saved.id)).document.state).toBe('issued')
  })

  it('issues through the preserved protocol once and never leaks underlying provider text', async () => {
    const saved = await prepare(), rt = runtime()
    const issue = vi.fn(rt.provider.adapter.issue)
    rt.provider.adapter = { issue }
    const issued = await issuePreparedInvoiceDocument(db, owner, rt, saved.id)
    expect(issued.error).toBeNull()
    expect(issued.document.state).toBe('issued')
    expect(await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).toEqual(issued)
    expect(issue).toHaveBeenCalledTimes(1)
    expect(issue.mock.calls[0]![1].idempotencyKey).toBe(`invoice-bound:v1:${saved.id}`)
  })

  it('does not issue a deactivated original connection or substitute another provider', async () => {
    const saved = await prepare(), rt = runtime()
    const issue = vi.fn(rt.provider.adapter.issue); rt.provider.adapter = { issue }
    await db.transaction(tx => setInvoiceIssuerActive(tx, owner, issuerId, false))
    const held = await issuePreparedInvoiceDocument(db, owner, rt, saved.id)
    expect(held.document.state).toBe('prepared')
    expect(held.error?.issued).toBe('no')
    expect(issue).not.toHaveBeenCalled()
    await expect(issuePreparedInvoiceDocument(db, owner, { ...rt, provider: { ...rt.provider, name: 'another' } }, saved.id)).rejects.toBeDefined()
    expect(await prepare()).toEqual(saved)
  })

  it('keeps an uncertain provider call claimed and recovers only from a matching read-only result', async () => {
    const saved = await prepare(), rt = runtime()
    const issue = vi.fn(async () => { throw new Error('provider-sensitive-internal-detail') }); rt.provider.adapter = { issue }
    const unknown = await issuePreparedInvoiceDocument(db, owner, rt, saved.id)
    expect(unknown.document.state).toBe('reconciliation_required')
    expect(serialized(unknown)).not.toContain('provider-sensitive-internal-detail')
    expect((await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).document.state).toBe('reconciliation_required')
    expect(issue).toHaveBeenCalledTimes(1)
    await expect(reconcilePreparedInvoiceDocument(db, owner, rt, saved.id)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_RECONCILIATION_UNAVAILABLE' })
    const read = vi.fn(async (_credentials: Readonly<Record<string,string>>, request: { idempotencyKey: string }) => ({ status: 'found' as const,
      idempotencyKey: request.idempotencyKey, documentType: 'invoice_receipt' as const, currency: 'USD', totalMinor: 2200n, result: result(request.idempotencyKey) }))
    rt.provider.reader = { read }
    await db.transaction(tx => setInvoiceIssuerActive(tx, owner, issuerId, false))
    const recovered = await reconcilePreparedInvoiceDocument(db, owner, rt, saved.id)
    expect(recovered.state).toBe('issued')
    expect(issue).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0]![1]).toMatchObject({ requestedAt: expect.any(Date) })
    expect((await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).document).toEqual(recovered)
  })

  it('does not adopt a mismatched provider lookup or free an unknown claim', async () => {
    const saved = await prepare(), rt = runtime()
    rt.provider.adapter = { async issue() { throw new Error('unknown') } }
    await issuePreparedInvoiceDocument(db, owner, rt, saved.id)
    rt.provider.reader = { async read(_credentials, request) { return { status: 'found', ...request, totalMinor: 1n, result: result(request.idempotencyKey) } } }
    await expect(reconcilePreparedInvoiceDocument(db, owner, rt, saved.id)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_CONFLICT' })
    rt.provider.reader = { async read() { return { status: 'unknown' } } }
    expect((await reconcilePreparedInvoiceDocument(db, owner, rt, saved.id)).state).toBe('reconciliation_required')
  })

  it('treats invalid provider success URLs as uncertain rather than issuing or enabling unsafe links', async () => {
    const saved = await prepare(), rt = runtime()
    rt.provider.adapter = { async issue(_credentials, spec) { return { ...result(spec.idempotencyKey), documentUrl: 'javascript:alert(1)' } } }
    expect((await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).document.state).toBe('reconciliation_required')
    expect((await getInvoiceDocument(db, owner, saved.id))?.result).toBeNull()
  })

  it('keeps actual provider exceptions uncertain even when they resemble a safe internal rejection', async () => {
    const saved = await prepare(), rt = runtime()
    const issue = vi.fn(async () => { throw { code: 'CREDENTIAL_INVALID', issued: 'no', message: 'private-token-in-error' } })
    rt.provider.adapter = { issue }
    const rejected = await issuePreparedInvoiceDocument(db, owner, rt, saved.id)
    expect(rejected.error).toMatchObject({ issued: 'unknown', message: 'PROVIDER_REJECTED' })
    expect(rejected.document.state).toBe('reconciliation_required')
    expect((await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).document.state).toBe('reconciliation_required')
    expect(issue).toHaveBeenCalledTimes(1)
    rt.provider.reader = { async read() { throw { name: 'InvoiceIssuerError', code: 'ISSUER_INTEGRITY', httpStatus: 500, message: 'private-lookup-token' } } }
    await expect(reconcilePreparedInvoiceDocument(db, owner, rt, saved.id)).rejects.toMatchObject({
      code: 'INVOICE_DOCUMENT_INTEGRITY', message: 'INVOICE_DOCUMENT_INTEGRITY',
    })
  })

  it('denies foreign issuance and rejects tampered original content before a provider call', async () => {
    const saved = await prepare(), rt = runtime()
    const issue = vi.fn(rt.provider.adapter.issue); rt.provider.adapter = { issue }
    await expect(issuePreparedInvoiceDocument(db, foreign, rt, saved.id)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_NOT_FOUND' })
    await expect(reconcilePreparedInvoiceDocument(db, foreign, rt, saved.id)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_NOT_FOUND' })
    await db.execute(sql`UPDATE invoice_prepared_line SET description='changed source' WHERE prepared_id=${saved.id}::uuid`)
    await expect(issuePreparedInvoiceDocument(db, owner, rt, saved.id)).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_INTEGRITY' })
    expect(issue).not.toHaveBeenCalled()
  })

  it('retains credit-note capacity when issuance is uncertain', async () => {
    const original = await prepare(); await issuePreparedInvoiceDocument(db, owner, runtime(), original.id)
    const note = { ...input('full-credit'), originalDocumentId: original.id, document: { ...input().document, docType: 'credit_note' as const, payments: [] } }
    const saved = await prepare(note), rt = runtime()
    rt.provider.adapter = { async issue() { throw new Error('unconfirmed result') } }
    expect((await issuePreparedInvoiceDocument(db, owner, rt, saved.id)).document.state).toBe('reconciliation_required')
    await expect(prepare({ ...note, sourceId: 'extra-credit' })).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_EXCEEDS_ORIGINAL' })
  })

  it('caps prepared credit notes against the actual issued original document principal', async () => {
    const original = await prepare()
    await issuePreparedInvoiceDocument(db, owner, runtime(), original.id)
    const note = (sourceId: string, amount: bigint): PrepareInvoiceDocumentInput => ({ ...input(sourceId), sourceType: 'executed_refund',
      originalDocumentId: original.id, expectedTotalMinor: amount,
      document: { customer: input().document.customer, docType: 'credit_note', currency: 'USD', lang: 'en',
        lineItems: [{ description: 'Actual refund', qty: 1, unitAmountMinor: amount, taxTreatment: 'inclusive', vatRateBasisPoints: 1000 }] } })
    const first = await prepare(note('refund-one', 1100n)), second = await prepare(note('refund-two', 1100n))
    expect(first.originalDocumentId).toBe(original.id)
    expect(second.totalMinor).toBe(1100n)
    await expect(prepare(note('refund-three', 1n))).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_EXCEEDS_ORIGINAL' })
    expect(await prepare(note('refund-one', 1100n))).toEqual(first)
    const pendingOriginal = await prepare(input('not-issued'))
    await expect(prepare({ ...note('bad-original', 1n), originalDocumentId: pendingOriginal.id })).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_INVALID_STATE' })
  })

  it('rejects malformed, unsupported tax and payment evidence before creating any document', async () => {
    const invalid = [
      { ...input(), issuerId: crypto.randomUUID() },
      { ...input(), document: { ...input().document, lang: 'fr' } },
      { ...input(), document: { ...input().document, lineItems: new Array(1) } },
      { ...input(), document: { ...input().document, lineItems: [{ ...input().document.lineItems[0]!, taxTreatment: 'exclusive' as const }] } },
      { ...input(), document: { ...input().document, payments: [] } },
      { ...input(), document: { ...input().document, payments: [{ ...input().document.payments![0]!, date: '2026-02-31' }] } },
    ]
    for (const value of invalid) await expect(prepare(value)).rejects.toBeDefined()
    // The error names the field that the caller has written.
    await expect(prepare({ ...input(), document: { ...input().document, lineItems: [{ ...input().document.lineItems[0]!, qty: 0 }] } })).rejects.toMatchObject({ field: 'line.qty' })
    expect(await db.select().from(preparedInvoiceDocument)).toHaveLength(0)
    await expect(db.transaction(tx => prepareInvoiceDocument(tx, foreign, input()))).rejects.toMatchObject({ code: 'INVOICE_DOCUMENT_NOT_FOUND' })
  })

  it('paginates only the requested owner/source and preserves original rows through schema upgrades', async () => {
    const first = await prepare(), second = await prepare(input('second'))
    const page = await listInvoiceDocuments(db, owner, { limit: 1 })
    const next = await listInvoiceDocuments(db, owner, { limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([first.id, second.id]))
    expect(next.nextCursor).toBeNull()
    expect((await listInvoiceDocuments(db, owner, { limit: 10, sourceType: 'paid_order', sourceId: 'second' })).items).toEqual([second])
    expect((await listInvoiceDocuments(db, foreign, { limit: 10 })).items).toEqual([])
    await pushDocuments(db)
    expect(await getInvoiceDocument(db, owner, first.id)).toEqual(first)
  })

  it('requires genuine mutation transactions and validates structural error identities', async () => {
    await expect(prepareInvoiceDocument(db as unknown as PostgresTransaction<typeof invoiceDocumentsSchema>, owner, input()))
      .rejects.toSatisfy(isTransactionCapabilityError)
    const error = new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_INPUT', 'input')
    expect(isInvoiceDocumentError(error)).toBe(true)
    expect(isInvoiceDocumentError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isInvoiceDocumentError({ name: error.name, code: 'OTHER', httpStatus: 422, message: '' })).toBe(false)
  })
})
