import { getTransactionIdentity, type Transaction } from '@openprim/db'
import { pglite } from '@openprim/db/pglite'
import { describe, expect, it } from 'vitest'

type ContentSchema = { content: unknown }
type FieldsSchema = { fields: unknown }
type ContentModelSchema = ContentSchema & FieldsSchema

function acceptsContentTransaction(_tx: Transaction<ContentSchema>): void {}
function acceptsFieldsTransaction(_tx: Transaction<FieldsSchema>): void {}

describe('db callback transaction identity', () => {
  it('passes one combined callback transaction unchanged to narrow package seams', async () => {
    const db = pglite<ContentModelSchema>()

    await db.transaction(async (tx) => {
      acceptsContentTransaction(tx)
      acceptsFieldsTransaction(tx)

      expect(getTransactionIdentity(tx)).toBe(getTransactionIdentity(tx))
    })
  })
})
