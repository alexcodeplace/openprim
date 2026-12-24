import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { withTransactionIdentity } from '@openprim/db'
import { type DocumentSpec, type InvoiceDocumentResult, pushSchema } from './index.js'

export async function createTestDb(): Promise<{ db: TransactionalDatabase; close(): Promise<void> }> {
  const client = new PGlite()
  const db = withTransactionIdentity(drizzle(client)) as unknown as TransactionalDatabase

  try {
    await pushSchema(db)
  } catch (error) {
    await client.close()
    throw error
  }

  return { db, close: () => client.close() }
}

export function createDocumentSpec(idempotencyKey: string = crypto.randomUUID()): DocumentSpec {
  return {
    customer: {
      name: 'Jane Buyer',
      email: 'jane@example.test',
      taxId: 'TAX-123',
    },
    lineItems: [
      {
        description: 'Plugin backend core invoice',
        quantity: 2,
        unitAmountMinor: 2_500n,
        taxTreatment: 'exclusive',
        vatRateBasisPoints: 1800,
      },
    ],
    currency: 'USD',
    idempotencyKey,
    docType: 'invoice',
  }
}

export function createReceiptDocumentSpec(idempotencyKey: string = crypto.randomUUID()): DocumentSpec {
  return {
    ...createDocumentSpec(idempotencyKey),
    docType: 'receipt',
    payments: [
      {
        method: 'bank_transfer',
        amountMinor: 5_000n,
        date: '2026-09-04',
        currency: 'USD',
        reference: 'bank-ref-1',
        bankName: 'Example Bank',
        bankBranch: '123',
        bankAccount: '456789',
      },
    ],
  }
}

export function createInvoiceResult(idempotencyKey: string): InvoiceDocumentResult {
  return {
    documentId: `doc-${idempotencyKey}`,
    documentNumber: `INV-${idempotencyKey}`,
    documentUrl: `https://example.test/docs/${encodeURIComponent(idempotencyKey)}`,
  }
}

export async function countInvoiceDocuments(db: TransactionalDatabase): Promise<number> {
  const result = await db.execute(sql`SELECT COUNT(*)::int AS count FROM invoice_document`)
  return firstCount(result)
}

function firstCount(result: unknown): number {
  const rows = (Array.isArray(result) ? result : (result as { rows?: Array<{ count: number }> }).rows) ?? []
  return Number(rows[0]?.count ?? 0)
}
