import { and, eq, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { invoiceIssuerConnection, type InvoiceIssuersSchema } from './schema.js'
import type { InvoiceIssuer, InvoiceIssuerScope } from './types.js'
import { integrity, InvoiceIssuerError } from './errors.js'
import * as v from './validate.js'

export type IssuerRow = typeof invoiceIssuerConnection.$inferSelect
export function view(row: IssuerRow): InvoiceIssuer {
  try {
    const issuer: InvoiceIssuer = { id: v.uuid(row.id, 'id'), ownerRef: v.text(row.ownerRef, 'ownerRef'),
      provider: v.provider(row.provider), operationId: v.id(row.operationId, 'operationId'),
      credentialRef: v.text(row.credentialRef, 'credentialRef'), currencies: v.codes(row.currencies, 'currencies'),
      languages: v.codes(row.languages, 'languages'), active: v.flag(row.active),
      verifiedAt: v.date(row.verifiedAt, 'verifiedAt'), createdAt: v.date(row.createdAt, 'createdAt') }
    integrity(issuer.createdAt.getTime() >= issuer.verifiedAt.getTime())
    integrity(JSON.stringify(issuer.currencies) === JSON.stringify(row.currencies)
      && JSON.stringify(issuer.languages) === JSON.stringify(row.languages))
    return issuer
  } catch { throw new InvoiceIssuerError('ISSUER_INTEGRITY') }
}
export async function byOperation<S extends InvoiceIssuersSchema>(q: Querier<S>, scope: InvoiceIssuerScope, operationId: string): Promise<IssuerRow | null> {
  const [row] = await q.select().from(invoiceIssuerConnection).where(and(eq(invoiceIssuerConnection.ownerRef, scope.ownerRef),
    eq(invoiceIssuerConnection.operationId, operationId))).limit(1)
  return row ?? null
}
export async function byId<S extends InvoiceIssuersSchema>(q: Querier<S>, scope: InvoiceIssuerScope, id: string, lock = false): Promise<IssuerRow | null> {
  const query = q.select().from(invoiceIssuerConnection).where(and(eq(invoiceIssuerConnection.ownerRef, scope.ownerRef), eq(invoiceIssuerConnection.id, id))).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  return row ?? null
}
export async function databaseNow<S extends InvoiceIssuersSchema>(q: Querier<S>): Promise<Date> {
  const rows = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const value = rows[0]?.now
  integrity(rows.length === 1 && typeof value === 'string' && /^-?\d{1,16}$/.test(value))
  const millis = Number(value)
  integrity(Number.isSafeInteger(millis))
  try { return v.date(new Date(millis), 'now') } catch { throw new InvoiceIssuerError('ISSUER_INTEGRITY') }
}
