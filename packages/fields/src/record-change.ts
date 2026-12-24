import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import {
  assertFieldsAuthorized, assertReceiptReplay, fieldsReceiptWrite, FieldsLifecycleError, readFieldsReceipt,
} from './definition-lifecycle.js'
import { assertNoImport } from './definitions.js'
import type { EntityRef } from './model.js'
import { writeOnce, type FieldsDb, type PlannedWrite, type Reader } from './one-write.js'
import type { FieldStorageValue } from './schema.js'
import { contextOf, type AuthorizedFieldsContext, type FieldsCallOptions } from './types.js'

export interface FieldsChange {
  readonly action: 'values.saved' | 'values.removed' | 'options.saved' | 'blocks.saved' | 'blocks.removed' | 'revision.saved' | 'revision.restored'
  /** The kind of record. For an options page it is `options`, and `id` is the key of the page. */
  readonly type: string
  readonly id: string
  readonly userId: string
  readonly at: Date
}

export interface ChangeOptions {
  /** Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. */
  onChange?(change: FieldsChange): readonly SQLWrapper[]
}

/** For a change of a block document, an options page or a version of a record. */
export interface FieldsRecordOptions extends FieldsCallOptions, ChangeOptions {}

export const isUnused = (operationId: string): SQL => sql`NOT EXISTS (SELECT 1 FROM fields_operation_receipts WHERE operation_id = ${operationId})`

/** One change of a record. The same call with the same `operationId` changes nothing the second time, and `again` answers it. */
export async function changeRecord<T>(db: FieldsDb, actor: Actor, options: FieldsRecordOptions, change: {
  readonly entity: EntityRef
  readonly action: FieldsChange['action']
  readonly operationId: string
  readonly kind: string
  readonly requestHash: string
  again(reader: Reader, saved: Readonly<Record<string, unknown>>): Promise<T>
  plan(reader: Reader, context: AuthorizedFieldsContext): Promise<PlannedWrite<T> & { readonly saved: FieldStorageValue }>
}): Promise<T> {
  const { entity, action, operationId, kind, requestHash } = change
  if (typeof operationId !== 'string' || !operationId || operationId.length > 256) throw new FieldsLifecycleError('validation', 'operationId is required', 'operationId')
  return writeOnce(db, `values:${entity.entityType}:${entity.entityId}`, async (reader) => {
    const context = await assertFieldsAuthorized(contextOf(actor, options), 'write', entity)
    const receipt = { kind, context, requestHash }
    const done = await readFieldsReceipt(reader, operationId)
    if (done) {
      assertReceiptReplay(done, receipt)
      return { checks: [], writes: [], result: await change.again(reader, done.result as Readonly<Record<string, unknown>>) }
    }
    await assertNoImport(reader, entity)
    const { checks, writes, saved, result } = await change.plan(reader, context)
    return {
      checks: [...checks, isUnused(operationId)],
      writes: [...writes, fieldsReceiptWrite({ ...receipt, operationId, result: saved }),
        ...options.onChange?.({ action, type: entity.entityType, id: entity.entityId, userId: actor.userId, at: new Date() }) ?? []],
      result,
    }
  })
}
