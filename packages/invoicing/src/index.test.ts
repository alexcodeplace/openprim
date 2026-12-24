import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { MockInvoiceProvider, issueInvoice, pushSchema, type DocumentSpec, type InvoiceDocumentResult } from './index.js'
import {
  countInvoiceDocuments,
  createDocumentSpec,
  createInvoiceResult,
  createReceiptDocumentSpec,
  createTestDb,
} from './test-fixture.js'

describe('@openprim/invoicing', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>
  let db: Awaited<ReturnType<typeof createTestDb>>['db']
  beforeAll(async () => { fixture = await createTestDb(); db = fixture.db })
  beforeEach(async () => { await db.execute(sql`TRUNCATE TABLE invoice_document`) })
  afterAll(async () => { await fixture?.close() })

  it('rejects a receipt without payments before claiming or calling the provider', async () => {
    const provider = new MockInvoiceProvider()
    const spec = { ...createDocumentSpec('receipt-no-payments'), docType: 'receipt' as const }

    const result = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'PAYMENT_EVIDENCE_REQUIRED',
        issued: 'no',
        message: 'payments must contain at least one row for receipt and invoice_receipt documents',
      },
    })
    expect(provider.calls).toHaveLength(0)
    expect(await countInvoiceDocuments(db)).toBe(0)
  })

  it('rejects payment totals that do not equal the line-item total', async () => {
    const provider = new MockInvoiceProvider()
    const spec = createReceiptDocumentSpec('receipt-total-mismatch')
    spec.payments![0]!.amountMinor = 4_999n

    const result = await issueInvoice(db, provider, {}, spec)

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'PAYMENT_TOTAL_MISMATCH',
        issued: 'no',
        message: expect.stringContaining('4999'),
      },
    })
    expect(result.ok || result.error.message).toContain('5000')
  })

  it('rejects an invoice carrying payment evidence', async () => {
    const provider = new MockInvoiceProvider()
    const spec = { ...createDocumentSpec('invoice-with-payments'), payments: createReceiptDocumentSpec().payments }

    const result = await issueInvoice(db, provider, {}, spec)

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'PAYMENT_EVIDENCE_REQUIRED', issued: 'no' },
    })
    expect(result.ok || result.error.message).toContain('invoice documents must not carry payments')
  })

  it('issues a receipt with one valid bank-transfer payment exactly once', async () => {
    const provider = new MockInvoiceProvider()
    const spec = createReceiptDocumentSpec('receipt-bank-transfer')

    const result = await issueInvoice(db, provider, {}, spec)

    expect(result.ok).toBe(true)
    expect(provider.calls).toHaveLength(1)
  })

  it('issues via the mock provider and replays the stored result for the same idempotencyKey', async () => {
    const spec = createDocumentSpec('idem-invoice-success')
    const expected = createInvoiceResult(spec.idempotencyKey)
    const provider = new MockInvoiceProvider(
      async (_credential: unknown, callSpec: DocumentSpec): Promise<InvoiceDocumentResult> =>
        createInvoiceResult(callSpec.idempotencyKey),
    )

    const first = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)
    const second = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)

    expect(first).toEqual({ ok: true, result: expected })
    expect(second).toEqual(first)
    expect(provider.issueCallCount.current).toBe(1)
    expect(await countInvoiceDocuments(db)).toBe(1)
  })

  it('releases a definitively rejected claim so a retry calls the provider again', async () => {
    const spec = createDocumentSpec('idem-invoice-error')
    let reject = true
    const provider = new MockInvoiceProvider(async () => {
      if (reject) throw new Error('provider exploded')
      return createInvoiceResult(spec.idempotencyKey)
    })

    const first = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)
    reject = false
    const second = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)

    expect(first).toEqual({
      ok: false,
      error: { code: 'PROVIDER_REJECTED', issued: 'no', message: 'provider exploded' },
    })
    expect(second).toEqual({ ok: true, result: createInvoiceResult(spec.idempotencyKey) })
    expect(provider.issueCallCount.current).toBe(2)
    expect(await countInvoiceDocuments(db)).toBe(1)
  })

  it('calls the provider exactly once when two concurrent issueInvoice calls race the same idempotencyKey', async () => {
    const spec = createDocumentSpec('idem-invoice-race')
    const expected = createInvoiceResult(spec.idempotencyKey)
    const provider = new MockInvoiceProvider(
      async (_credential: unknown, callSpec: DocumentSpec): Promise<InvoiceDocumentResult> => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return createInvoiceResult(callSpec.idempotencyKey)
      },
    )

    const [first, second] = await Promise.all([
      issueInvoice(db, provider, { apiKey: 'secret' }, spec),
      issueInvoice(db, provider, { apiKey: 'secret' }, spec),
    ])

    expect(first).toEqual({ ok: true, result: expected })
    expect(second).toEqual(first)
    expect(provider.issueCallCount.current).toBe(1)
    expect(await countInvoiceDocuments(db)).toBe(1)
  })

  it('reclaims a stale pending row with a fresh token that fences the prior claimant', async () => {
    const spec = createDocumentSpec('idem-invoice-stale-claim')
    const expected = createInvoiceResult(spec.idempotencyKey)
    const provider = new MockInvoiceProvider(
      async (_credential: unknown, callSpec: DocumentSpec): Promise<InvoiceDocumentResult> =>
        createInvoiceResult(callSpec.idempotencyKey),
    )

    await db.execute(sql`
      INSERT INTO invoice_document (
        idempotency_key, document_id, document_number, document_url, claim_token, provider_called_at, created_at
      )
      VALUES (${spec.idempotencyKey}, '', '', '', 'old-token', NULL, NOW() - INTERVAL '10 minutes')
    `)

    const result = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)
    const staleStamp = await db.execute(sql`
      UPDATE invoice_document
      SET provider_called_at = NOW()
      WHERE idempotency_key = ${spec.idempotencyKey}
        AND claim_token = 'old-token'
      RETURNING idempotency_key
    `)

    expect(result).toEqual({ ok: true, result: expected })
    expect(unwrapTestRows(staleStamp)).toHaveLength(0)
    expect(provider.issueCallCount.current).toBe(1)
    expect(await countInvoiceDocuments(db)).toBe(1)
  })

  it('deletes a pending claim only when the release token owns it', async () => {
    const spec = createDocumentSpec('idem-invoice-token-release')

    await db.execute(sql`
      INSERT INTO invoice_document (
        idempotency_key, document_id, document_number, document_url, claim_token
      )
      VALUES (${spec.idempotencyKey}, '', '', '', 'right-token')
    `)

    const wrongRelease = await db.execute(sql`
      DELETE FROM invoice_document
      WHERE idempotency_key = ${spec.idempotencyKey}
        AND document_id = ''
        AND claim_token = 'wrong-token'
      RETURNING idempotency_key
    `)
    const rightRelease = await db.execute(sql`
      DELETE FROM invoice_document
      WHERE idempotency_key = ${spec.idempotencyKey}
        AND document_id = ''
        AND claim_token = 'right-token'
      RETURNING idempotency_key
    `)

    expect(unwrapTestRows(wrongRelease)).toHaveLength(0)
    expect(unwrapTestRows(rightRelease)).toHaveLength(1)
  })

  it('requires reconciliation for a stale pending row after the provider was called', async () => {
    const spec = createDocumentSpec('idem-invoice-stale-provider-called')
    const provider = new MockInvoiceProvider()

    await db.execute(sql`
      INSERT INTO invoice_document (
        idempotency_key, document_id, document_number, document_url, provider_called_at, created_at
      )
      VALUES (
        ${spec.idempotencyKey}, '', '', '',
        NOW() - INTERVAL '9 minutes', NOW() - INTERVAL '10 minutes'
      )
    `)

    const result = await issueInvoice(db, provider, { apiKey: 'secret' }, spec)

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'RECONCILE_REQUIRED',
        issued: 'unknown',
        message: expect.stringContaining('idempotency key'),
      },
    })
    expect(result.ok || result.error.message).toContain('remarks')
    expect(provider.issueCallCount.current).toBe(0)
  }, 10_000)
})

it('keeps the rows of a table that an app made itself, and refuses one that could take an invoice twice', async () => {
  const { db, close } = await createTestDb()
  const remake = async (unique: string) => {
    await db.execute(sql`DROP TABLE invoice_document`)
    await db.execute(sql.raw(`CREATE TABLE invoice_document (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), idempotency_key text NOT NULL ${unique},
      document_id text NOT NULL, document_number text NOT NULL, document_url text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`))
  }
  try {
    await remake('UNIQUE')
    await db.execute(sql`INSERT INTO invoice_document (idempotency_key, document_id, document_number, document_url) VALUES ('old', 'doc-1', 'INV-1', 'https://example.test/1')`)
    await pushSchema(db)
    await pushSchema(db)
    expect(await countInvoiceDocuments(db)).toBe(1)
    const provider = new MockInvoiceProvider()
    expect(await issueInvoice(db, provider, {}, createDocumentSpec('old'))).toMatchObject({ ok: true, result: { documentId: 'doc-1' } })
    expect(await issueInvoice(db, provider, {}, createDocumentSpec('new'))).toMatchObject({ ok: true })
    expect(provider.calls).toHaveLength(1)

    await remake('')
    await expect(pushSchema(db)).rejects.toThrow()
    expect(unwrapTestRows(await db.execute(sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'invoice_document' AND column_name = 'claim_token'`))).toEqual([])
  } finally {
    await close()
  }
})

function unwrapTestRows(result: unknown): unknown[] {
  return (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows) ?? []
}
