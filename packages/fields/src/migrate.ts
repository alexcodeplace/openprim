import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/d1'
import { sql } from 'drizzle-orm'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import type { FieldsMigrationAdapter, FieldsSchema } from './schema.js'

/** The tables and indexes, one statement each, for a migration file of yours. `pushSchema` runs them for you. */
export function fieldsMigrationSql(adapter: FieldsMigrationAdapter): readonly string[] {
  return [...fieldsRecursiveEavForwardMigrationSql(adapter), ...fieldsRuntimeMigrationSql(adapter)]
}

/** Creates the tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends FieldsSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? fieldsMigrationSql('d1').map((statement) => sql.raw(statement)) : fieldsMigrationSql('postgres').map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}

export { moveOldFields, type MovedFields, type MoveOldFieldsOptions } from './migrations/move-old-fields.js'
export {
  exportFields, previewFieldsImport, startFieldsImport, getFieldsImport, continueFieldsImport, publishFieldsImport, undoFieldsImport,
  type FieldsExportInput, type FieldsImportInput, type FieldsImportOptions, type FieldsImportJob, type FieldsImportPreview,
} from './transfer.js'
export { recordFieldsTransfer, type RecordFieldsTransfer, type RecordFieldsTransferInput, type RecordFieldsTransferOptions } from './record-fields-transfer.js'
export {
  FieldsImportError, isFieldsImportError,
  type FieldsExportManifest, type FieldsImportConflict, type FieldsImportErrorCode, type FieldsImportEvent, type FieldsImportRemappers, type OnFieldsImportChange,
} from './import.js'
