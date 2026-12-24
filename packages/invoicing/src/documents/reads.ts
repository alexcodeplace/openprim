import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { cursorAfter } from '../cursor.js'
import type { InvoiceIssuerScope } from '../issuers/types.js'
import { scope as copyScope } from '../issuers/validate.js'
import { preparedInvoiceDocument, type InvoiceDocumentsSchema } from './schema.js'
import { header, view } from './rows.js'
import { safely } from './errors.js'
import type { InvoiceDocumentListInput, InvoiceDocumentPage, PreparedInvoiceDocument } from './types.js'
import * as v from './validate.js'

export async function getInvoiceDocument<S extends InvoiceDocumentsSchema>(q: Querier<S>, scopeValue: InvoiceIssuerScope, idValue: string): Promise<PreparedInvoiceDocument | null> {
  const scope = copyScope(scopeValue), id = v.uuid(idValue, 'id')
  return safely(async () => { const row = await header(q, scope, id); return row ? view(q, row) : null })
}
export async function listInvoiceDocuments<S extends InvoiceDocumentsSchema>(q: Querier<S>, scopeValue: InvoiceIssuerScope, input: InvoiceDocumentListInput): Promise<InvoiceDocumentPage> {
  const scope = copyScope(scopeValue)
  v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100)
  const cursor = v.cursor(input.cursor)
  const sourceType = input.sourceType === undefined ? undefined : v.id(input.sourceType, 'sourceType')
  const sourceId = input.sourceId === undefined ? undefined : v.id(input.sourceId, 'sourceId')
  return safely(async () => {
    const rows = await q.select().from(preparedInvoiceDocument).where(and(eq(preparedInvoiceDocument.ownerRef, scope.ownerRef),
      sourceType === undefined ? undefined : eq(preparedInvoiceDocument.sourceType, sourceType),
      sourceId === undefined ? undefined : eq(preparedInvoiceDocument.sourceId, sourceId),
      cursor === undefined ? undefined : or(lt(preparedInvoiceDocument.createdAt, cursor.createdAt),
        and(eq(preparedInvoiceDocument.createdAt, cursor.createdAt), lt(preparedInvoiceDocument.id, cursor.id)))))
      .orderBy(desc(preparedInvoiceDocument.createdAt), desc(preparedInvoiceDocument.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    const items: PreparedInvoiceDocument[] = []
    for (const row of selected) items.push(await view(q, row))
    return { items, nextCursor: rows.length > limit && last ? cursorAfter(last) : null }
  })
}
