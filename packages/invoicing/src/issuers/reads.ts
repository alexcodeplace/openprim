import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { cursorAfter } from '../cursor.js'
import { invoiceIssuerConnection, type InvoiceIssuersSchema } from './schema.js'
import type { InvoiceIssuer, InvoiceIssuerListInput, InvoiceIssuerPage, InvoiceIssuerScope } from './types.js'
import { byId, view } from './rows.js'
import { safely } from './errors.js'
import * as v from './validate.js'

export async function getInvoiceIssuer<S extends InvoiceIssuersSchema>(q: Querier<S>, scopeValue: InvoiceIssuerScope, issuerId: string): Promise<InvoiceIssuer | null> {
  const scope = v.scope(scopeValue), id = v.uuid(issuerId, 'issuerId')
  return safely(async () => { const row = await byId(q, scope, id); return row ? view(row) : null })
}
export async function listInvoiceIssuers<S extends InvoiceIssuersSchema>(q: Querier<S>, scopeValue: InvoiceIssuerScope, input: InvoiceIssuerListInput): Promise<InvoiceIssuerPage> {
  const scope = v.scope(scopeValue)
  v.object(input, 'input')
  const limit = v.limit(input.limit)
  const cursor = v.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select().from(invoiceIssuerConnection).where(and(eq(invoiceIssuerConnection.ownerRef, scope.ownerRef),
      cursor === undefined ? undefined : or(lt(invoiceIssuerConnection.createdAt, cursor.createdAt),
        and(eq(invoiceIssuerConnection.createdAt, cursor.createdAt), lt(invoiceIssuerConnection.id, cursor.id)))))
      .orderBy(desc(invoiceIssuerConnection.createdAt), desc(invoiceIssuerConnection.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    return { items: selected.map(view), nextCursor: rows.length > limit && last ? cursorAfter(last) : null }
  })
}
