import type { Attributes } from '@openprim/blocks'
import type { Transaction } from '@tiptap/pm/state'
import { selectBlocks } from '../editing/block-selection'
import { changeValues } from '../editing/commands'
import { around, boxOf, COLUMN, COLUMNS, inside, valuesIn, type Found } from './nodes'

/** The columns around the selection, and the column in them that it is in. */
function chosen(tr: Transaction): { columns: Found | null; column: Found | null } {
  const [columns, column] = [around(tr.selection.$from, COLUMNS), around(tr.selection.$from, COLUMN)]
  return { columns, column: column && (!columns || column.start > columns.start) ? column : null }
}

/** What a new column takes over: the width of the one beside it, and where all of them stand. */
function valuesBeside(columns: Found, beside: Found | null): Attributes {
  const { width }: Attributes = beside ? valuesIn(beside.node) : {}
  const { verticalAlignment } = valuesIn(columns.node)
  return { ...(typeof verticalAlignment === 'string' && { verticalAlignment }), ...(width !== undefined && { width }) }
}

/** Gives a new column without anything in it the width of the one beside it. */
export function widthAround(tr: Transaction, column: Found, columns: Found, beside: Found | null): void {
  if (Object.keys(valuesIn(column.node)).length === 0 && inside(column).length === 0) changeValues(tr, column.start, valuesBeside(columns, beside))
}

/** Adds an empty column behind the chosen one, as wide as that, or behind the last one. */
export function addColumn(tr: Transaction): boolean {
  const { columns, column } = chosen(tr)
  const beside = column ?? (columns && inside(columns).at(-1)) ?? null
  if (!columns) return false
  const made = boxOf(tr.doc.type.schema, 'core/column', valuesBeside(columns, beside), [])
  if (!made) return false
  const place = beside ? beside.start + beside.node.nodeSize : columns.start + 2
  tr.insert(place, made)
  selectBlocks(tr, place, place + made.nodeSize)
  return true
}

/** The columns and every one of them say the same. One column alone speaks for itself, and then the columns say `null`, as in WordPress. */
export function placeColumns(tr: Transaction, place: string | undefined): boolean {
  const { columns, column } = chosen(tr)
  if (column) {
    changeValues(tr, column.start, { verticalAlignment: place })
    if (columns) changeValues(tr, columns.start, { verticalAlignment: null })
  } else if (columns) {
    for (const { start } of inside(columns)) changeValues(tr, start, { verticalAlignment: place })
    changeValues(tr, columns.start, { verticalAlignment: place })
  }
  return tr.docChanged
}
