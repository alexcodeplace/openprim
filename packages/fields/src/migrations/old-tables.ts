import { sql } from 'drizzle-orm'
import { FieldsLifecycleError } from '../definition-lifecycle.js'
import type { Reader } from '../one-write.js'
import { FIELDS_RECURSIVE_EAV_MIGRATION_ID } from './recursive-eav.js'

/** Whether this database has the older tables and nobody has finished moving them. An app that did it by itself calls that `enforced`. */
export async function hasOldTables(db: Reader, d1: boolean): Promise<boolean> {
  const exists = (name: string) => d1
    ? sql`EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ${name})`
    : sql`to_regclass(${name}) IS NOT NULL`
  const result = await db.execute(sql`SELECT 1 AS found WHERE ${exists('field_values')} AND ${exists('field_groups')} AND NOT EXISTS
    (SELECT 1 FROM fields_migration_checkpoints WHERE migration_id = ${FIELDS_RECURSIVE_EAV_MIGRATION_ID} AND phase IN ('complete', 'enforced'))`)
  return rowCount(result) > 0
}

const moved = new WeakSet<object>()

/** Without this, the values of an app that has not called `moveOldFields` yet would look empty, and a change would lose the others. */
export async function assertOldFieldsMoved(db: Reader, client: object, d1: boolean): Promise<void> {
  if (moved.has(client)) return
  if (await hasOldTables(db, d1) && rowCount(await db.execute(sql`SELECT 1 AS found FROM field_values LIMIT 1`)) > 0) {
    throw new FieldsLifecycleError('capability-unavailable', 'the values of an older version are not moved yet. Call moveOldFields(db, { groups }) from @openprim/fields until it is done')
  }
  moved.add(client)
}

const rowCount = (result: unknown): number => (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows).length

/** The two tables of the older fields. Nothing writes to them any more; `moveOldFields` reads them. */
export const oldFieldsTablesSql = (): string =>
  `
CREATE TABLE IF NOT EXISTS field_values (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  group_id    text NOT NULL,
  field_key   text NOT NULL,
  ordinal     integer NOT NULL DEFAULT 0,
  value_text  text,
  value_num   numeric,
  value_bool  boolean,
  value_date  timestamptz(3),
  ref_type    text,
  ref_id      text,
  ref_meta    jsonb,
  created_at  timestamptz(3) NOT NULL DEFAULT NOW(),
  updated_at  timestamptz(3) NOT NULL DEFAULT NOW(),
  CONSTRAINT field_values_one_lane CHECK (
    (CASE WHEN value_text IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN value_num  IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN value_bool IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN value_date IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN ref_id     IS NOT NULL THEN 1 ELSE 0 END) = 1
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS field_values_entity_group_field_ord_uq
  ON field_values (entity_type, entity_id, group_id, field_key, ordinal);
CREATE INDEX IF NOT EXISTS field_values_entity_idx ON field_values (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS field_values_facet_text_idx ON field_values (entity_type, field_key, value_text);
CREATE INDEX IF NOT EXISTS field_values_facet_num_idx ON field_values (entity_type, field_key, value_num);
CREATE INDEX IF NOT EXISTS field_values_facet_date_idx ON field_values (entity_type, field_key, value_date);
CREATE INDEX IF NOT EXISTS field_values_ref_idx ON field_values (entity_type, ref_type, ref_id);
CREATE TABLE IF NOT EXISTS field_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL,
  sub_type    text,
  key         text NOT NULL,
  label       text NOT NULL,
  fields      jsonb NOT NULL,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz(3) NOT NULL DEFAULT NOW(),
  updated_at  timestamptz(3) NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS field_groups_entity_key_uq ON field_groups (entity_type, key);
`.trim()
