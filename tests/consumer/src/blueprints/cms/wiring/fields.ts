/**
 * cms blueprint · wiring seam for `@openprim/fields` composed with content.
 *
 * Host-owned glue: create the fields tables on the same PGlite client the CMS content fixture uses. No package edge content↔fields.
 *
 * In a consuming application's route, check first that this person may change this entry. `setValues` asks for the right
 * `fields.edit` only, because fields don't know who a record belongs to.
 */
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { fieldsSchema, pushSchema, registerFieldGroups, type Actor, type FieldsSchema, type SimpleFieldGroup } from '@openprim/fields'
import { createContentDb, type SeededContent } from './content.js'

export type FieldsDb = TransactionalDatabase<FieldsSchema>

export type SeededContentWithFields = SeededContent & { fieldsDb: FieldsDb; fieldsEditor: Actor }

/** Field group for content entries with the post subtype. */
export const contentAttrsGroup: SimpleFieldGroup = {
  key: 'content_attrs',
  label: 'Attributes',
  location: { entityType: 'content', subType: 'post' },
  fields: [{ type: 'text', key: 'material', label: 'Material' }],
}

export async function createContentWithFieldsDb(): Promise<SeededContentWithFields> {
  const seeded = await createContentDb()
  const fieldsDb = drizzle(seeded.client, { schema: fieldsSchema }) as unknown as FieldsDb
  await pushSchema(fieldsDb)
  await registerFieldGroups(fieldsDb, [contentAttrsGroup])
  return { ...seeded, fieldsDb, fieldsEditor: { userId: seeded.editorActor.userId, capabilities: ['fields.edit'] } }
}
