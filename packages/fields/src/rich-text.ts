import { FieldValidationError } from './errors.js'
import type { AnyFieldDefinition } from './schema.js'
import type { FieldsContext } from './types.js'

/** Cleans the rich text in the field values of a version. Values that are in use go through full validation instead. */
export async function cleanRichText(fields: readonly AnyFieldDefinition[], input: Readonly<Record<string, unknown>>, sanitizer: FieldsContext['sanitizer']): Promise<Record<string, unknown>> {
  const output: Record<string, unknown> = { ...input }
  const cleanRows = (rows: readonly { values?: unknown; layoutKey?: string }[], fieldsOf: (row: { layoutKey?: string }) => readonly AnyFieldDefinition[]) =>
    Promise.all(rows.map(async (row) => isMap(row.values) ? { ...row, values: await cleanRichText(fieldsOf(row), row.values, sanitizer) } : row))
  for (const field of fields) {
    const value = input[field.key]
    if (field.type === 'richText' && typeof value === 'string') {
      const clean = await sanitizer?.sanitizeHtml(value)
      if (typeof clean !== 'string') throw new FieldValidationError('sanitizer', 'is required to import richText')
      output[field.key] = clean
    } else if (field.type === 'group' && isMap(value)) output[field.key] = await cleanRichText(field.settings.fields, value, sanitizer)
    else if (field.type === 'repeater' && Array.isArray(value)) output[field.key] = await cleanRows(value, () => field.settings.fields)
    else if (field.type === 'flexible' && Array.isArray(value)) {
      output[field.key] = await cleanRows(value, (row) => field.settings.layouts.find(({ key }) => key === row.layoutKey)?.fields ?? [])
    }
  }
  return output
}
function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
