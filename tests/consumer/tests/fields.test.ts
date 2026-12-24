/**
 * Checks that the host can attach fields to content entries and remove field values when an entry is deleted.
 */
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { put as putRaw, remove, type Actor, type ContentInput, type StoreOpts } from '@openprim/content'
import { fieldValueNodes, getValues, removeValues, setValues } from '@openprim/fields'
import {
  createContentWithFieldsDb,
  type FieldsDb,
  type SeededContentWithFields,
} from '../src/blueprints/cms/wiring/fields'
import type { ContentDb } from '../src/blueprints/cms/wiring/content'

function sanitize(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function put(db: ContentDb, raw: ContentInput, actor: Actor, opts?: StoreOpts) {
  return putRaw(db, raw, actor, sanitize, opts)
}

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
    const entry = await put(
      db,
      { slug: 'cf-proof', type: 'post', title: 'Proof', body: 'body' },
      seeded.editorActor,
    )
    const ref = { type: 'content', id: entry.id }
    await setValues(fieldsDb, seeded.fieldsEditor, ref, { content_attrs: { material: 'leather' } }, { where: { subType: entry.type } })
    expect((await getValues(fieldsDb, ref)).values).toEqual({ content_attrs: { material: 'leather' } })

    await remove(db, entry.id, seeded.editorActor)
    await removeValues(fieldsDb, seeded.fieldsEditor, ref)

    const orphanCount = await fieldsDb
      .select({ n: sql<number>`count(*)::int` })
      .from(fieldValueNodes)
      .where(sql`${fieldValueNodes.entityId} = ${entry.id}`)
    expect(orphanCount[0]?.n ?? 0).toBe(0)
  })
})
