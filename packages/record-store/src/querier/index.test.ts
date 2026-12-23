import { sql } from 'drizzle-orm'
import { describe, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { runRecordStoreConformance } from '../conformance.js'
import type { RecordStore } from '../types.js'
import { makeQuerierRecordStore, pushSchema } from './index.js'
import { recordStoreSchema, recordStoreTable } from './table.js'

const TRUNCATE_RECORD_STORE = sql`TRUNCATE record_store RESTART IDENTITY`

type JsonRecord = Record<string, unknown>

type TestDb = ReturnType<typeof createPgliteClient<typeof recordStoreSchema>>

let sharedDb: TestDb | undefined

async function getTestDb(): Promise<TestDb> {
  if (sharedDb === undefined) {
    sharedDb = createPgliteClient({ schema: recordStoreSchema })
    await pushSchema(sharedDb)
  }
  return sharedDb
}

async function setupStore(opts?: {
  now?: () => string
  makeId?: () => string
}): Promise<RecordStore<JsonRecord>> {
  const db = await getTestDb()
  await db.execute(TRUNCATE_RECORD_STORE)
  return makeQuerierRecordStore<JsonRecord, typeof recordStoreSchema>(
    db,
    recordStoreTable,
    opts,
  )
}

describe('makeQuerierRecordStore', () => {
  it('conforms', async () => {
    await runRecordStoreConformance((opts) => setupStore(opts))
  }, 30_000)
})
