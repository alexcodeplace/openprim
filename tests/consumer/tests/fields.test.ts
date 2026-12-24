/**
 * Checks that the host can attach fields to content entries and remove field values when an entry is deleted.
 */
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { createEntry, remove } from '@openprim/content'
import { fieldValueNodes, getValues, removeValues, setValues } from '@openprim/fields'
import {
  createContentWithFieldsDb,
  type FieldsDb,
  type SeededContentWithFields,
} from '../src/blueprints/cms/wiring/fields'
import type { ContentDb } from '../src/blueprints/cms/wiring/content'

describe('fields consumer composition (content + fields — swap-survival)', () => {
  let seeded: SeededContentWithFields
  let db: ContentDb
  let fieldsDb: FieldsDb

  beforeEach(async () => {
    seeded = await createContentWithFieldsDb()
    db = seeded.db
    fieldsDb = seeded.fieldsDb
  })

  it('attaches code group values to a content entry and cleans up on delete', async () => {
    const entry = await createEntry(db, seeded.editorActor, { slug: 'cf-proof', type: 'post', title: 'Proof', body: 'body' }, { sanitize: (html) => html })
    const ref = { type: 'content', id: entry.id }
    await setValues(fieldsDb, seeded.fieldsEditor, ref, { content_attrs: { material: 'leather' } }, { where: { subType: entry.type } })
    expect((await getValues(fieldsDb, ref)).values).toEqual({ content_attrs: { material: 'leather' } })

    await remove(db, seeded.editorActor, entry.id)
    await removeValues(fieldsDb, seeded.fieldsEditor, ref)

    const orphanCount = await fieldsDb
      .select({ n: sql<number>`count(*)::int` })
      .from(fieldValueNodes)
      .where(sql`${fieldValueNodes.entityId} = ${entry.id}`)
    expect(orphanCount[0]?.n ?? 0).toBe(0)
  })
})
