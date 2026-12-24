import type { Editor } from '@tiptap/core'
import { Fragment, type Node as DocumentNode } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { CellSelection, isInTable, removeColumn, removeRow, selectedRect, TableMap, type TableRect } from '@tiptap/pm/tables'
import type { TablePart } from '@openprim/blocks/table'
import { LINE_BREAK } from '../document/names'
import { change } from '../editing/history'
import { isTooLarge } from './grid'

/* What can be done with the rows and columns of a table. A place is the number of a row or column, counted from 0. */

type Command = (tr: Transaction, rect: TableRect) => boolean
type Grid = Pick<TableRect, 'map' | 'table' | 'tableStart'>

/** Runs a command on the selected cells, as one undo step. `false` when it did nothing, or no cell is selected. */
export function inTable(editor: Editor, command: Command): boolean {
  const { state } = editor
  return isInTable(state) && change(editor, (tr) => command(tr, selectedRect(state)))
}

/** Whether a command would do something now. */
export const isPossible = (state: EditorState, command: Command): boolean => isInTable(state) && command(state.tr, selectedRect(state))

function gridAt(tr: Transaction, tableStart: number): Grid {
  const table = tr.doc.nodeAt(tableStart - 1)!
  return { table, map: TableMap.get(table), tableStart }
}

const cellAt = ({ map }: Grid, row: number, column: number): number => map.map[row * map.width + column]!

/** Puts the cursor into a cell, or selects several. */
function selectCells(tr: Transaction, tableStart: number, top: number, left: number, bottom = top + 1, right = left + 1): void {
  const grid = gridAt(tr, tableStart)
  const [first, last] = [tableStart + cellAt(grid, top, left), tableStart + cellAt(grid, bottom - 1, right - 1)]
  tr.setSelection(first === last ? TextSelection.create(tr.doc, first + 1) : CellSelection.create(tr.doc, first, last))
}

const emptyLike = ({ type, attrs: { align, scope } }: DocumentNode): DocumentNode => type.create({ align, scope })

const rowStart = ({ table, tableStart }: Grid, index: number): number => table.children.slice(0, index).reduce((size, row) => size + row.nodeSize, tableStart)

/** Puts empty rows before the one at `index`. They are like another one: in the same part, and with the same columns. */
function insertRows(tr: Transaction, grid: Grid, index: number, like: number, count = 1): void {
  const { map, table, tableStart } = grid
  const cells: DocumentNode[] = []
  for (let column = 0; column < map.width; column += 1) {
    const cell = cellAt(grid, like, column)
    const node = table.nodeAt(cell)!
    // A joined cell that reaches over the new rows gets longer.
    const isAcross = index > 0 && index < map.height && cellAt(grid, index - 1, column) === cellAt(grid, index, column)
    if (!isAcross) cells.push(emptyLike(node))
    else if (column === 0 || cellAt(grid, like, column - 1) !== cell) tr.setNodeAttribute(tableStart + cell, 'rowspan', node.attrs.rowspan + count)
  }
  const row = table.type.schema.nodes.tableRow!.create({ part: table.child(like).attrs.part }, cells)
  tr.insert(rowStart(grid, index), Array.from({ length: count }, () => row))
}

/** Puts empty columns before the one at `index`. Behind the end of a short row, nothing is there to be saved. */
function insertColumns(tr: Transaction, grid: Grid, index: number, like: number, count = 1): void {
  const { map, table, tableStart } = grid
  // From below, so that the places above stay the same.
  for (let row = map.height - 1; row >= 0; row -= 1) {
    const cell = cellAt(grid, row, like)
    const node = table.nodeAt(cell)!
    const isAcross = index > 0 && index < map.width && cellAt(grid, row, index - 1) === cellAt(grid, row, index)
    if (!isAcross) {
      const { scope, isMissing } = node.attrs
      tr.insert(tableStart + map.positionAt(row, index, table), Array.from({ length: count }, () => node.type.create({ scope, isMissing })))
    } else if (row === 0 || cellAt(grid, row - 1, like) !== cell) tr.setNodeAttribute(tableStart + cell, 'colspan', node.attrs.colspan + count)
  }
}

export const addRow = (side: 'above' | 'below'): Command => (tr, rect) => {
  const index = side === 'above' ? rect.top : rect.bottom
  insertRows(tr, rect, index, side === 'above' ? index : index - 1)
  selectCells(tr, rect.tableStart, index, rect.left)
  return true
}

export const addColumn = (side: 'before' | 'after'): Command => (tr, rect) => {
  const index = side === 'before' ? rect.left : rect.right
  insertColumns(tr, rect, index, side === 'before' ? index : index - 1)
  selectCells(tr, rect.tableStart, rect.top, index)
  return true
}

/** For Tab in the last cell. */
export const addLastRow: Command = (tr, rect) => {
  const { height } = rect.map
  insertRows(tr, rect, height, height - 1)
  selectCells(tr, rect.tableStart, height, 0)
  return true
}

function removeRowsAt(tr: Transaction, tableStart: number, top: number, bottom: number): void {
  for (let row = bottom - 1; row >= top; row -= 1) removeRow(tr, gridAt(tr, tableStart) as TableRect, row)
}

/** `false` when nothing of the table would be left. */
export const removeRows: Command = (tr, { map, tableStart, top, bottom, left }) => {
  if (bottom - top === map.height) return false
  removeRowsAt(tr, tableStart, top, bottom)
  selectCells(tr, tableStart, Math.min(top, gridAt(tr, tableStart).map.height - 1), left)
  return true
}

/** `false` when nothing of the table would be left. */
export const removeColumns: Command = (tr, { map, tableStart, top, left, right }) => {
  if (right - left === map.width) return false
  for (let column = right - 1; column >= left; column -= 1) removeColumn(tr, gridAt(tr, tableStart) as TableRect, column)
  selectCells(tr, tableStart, top, Math.min(left, gridAt(tr, tableStart).map.width - 1))
  return true
}

/** One place back or on. A row stays in its part of the table, and nothing goes through a joined cell. */
export const moveLines = (what: 'row' | 'column', step: -1 | 1): Command => (tr, rect) => {
  const { map, table, tableStart, top, bottom, left, right } = rect
  const isRow = what === 'row'
  const across = Array.from({ length: isRow ? map.width : map.height }, (_, at) => at)
  const at = (line: number, place: number) => (isRow ? cellAt(rect, line, place) : cellAt(rect, place, line))
  /** Whether a cell belongs to this one and to the next one. */
  const isJoined = (line: number) => across.some((place) => at(line, place) === at(line + 1, place))
  const end = (isRow ? map.height : map.width) - 1
  let [first, last] = isRow ? [top, bottom - 1] : [left, right - 1]
  while (first > 0 && isJoined(first - 1)) first -= 1
  while (last < end && isJoined(last)) last += 1

  // The neighbour goes to the other side of them, so that several go together.
  const from = step < 0 ? first - 1 : last + 1
  if (from < 0 || from > end || (step < 0 ? from > 0 && isJoined(from - 1) : from < end && isJoined(from))) return false
  const goal = step < 0 ? last + 1 : first
  const move = (node: DocumentNode, start: number, to: number) => {
    if (to > start) tr.insert(to, node).delete(start, start + node.nodeSize)
    else tr.delete(start, start + node.nodeSize).insert(to, node)
  }
  if (isRow) {
    const partOf = (row: number) => table.child(row).attrs.part as TablePart
    if (partOf(from) !== partOf(first) || partOf(from) !== partOf(last)) return false
    move(table.child(from), rowStart(rect, from), rowStart(rect, goal))
    selectCells(tr, tableStart, top + step, left, bottom + step, right)
    return true
  }
  // From below, so that the places above stay the same.
  for (let row = map.height - 1; row >= 0; row -= 1) {
    const cell = cellAt(rect, row, from)
    if (row === 0 || cellAt(rect, row - 1, from) !== cell) move(table.nodeAt(cell)!, tableStart + cell, tableStart + map.positionAt(row, goal, table))
  }
  selectCells(tr, tableStart, top, left + step, bottom, right + step)
  return true
}

/** Where the words stand in the selected columns. `null` leaves it to the page. */
export const alignColumns = (align: string | null): Command => (tr, { map, tableStart, left, right }) => {
  for (const cell of map.cellsInRect({ left, right, top: 0, bottom: map.height })) tr.setNodeAttribute(tableStart + cell, 'align', align)
  return true
}

export const hasPart = (table: DocumentNode, part: TablePart): boolean => table.children.some((row) => row.attrs.part === part)

/** Adds an empty header or footer, or takes it away with everything in it. `false` when nothing of the table would be left. */
export function switchPart(tr: Transaction, tableStart: number, part: 'head' | 'foot', isOn: boolean): boolean {
  const grid = gridAt(tr, tableStart)
  const { map, table } = grid
  if (isOn) {
    const { nodes } = table.type.schema
    const type = nodes[part === 'head' ? 'tableHeader' : 'tableCell']!
    const cells = Array.from({ length: map.width }, (_, column) => type.create({ align: table.nodeAt(cellAt(grid, 0, column))!.attrs.align }))
    tr.insert(part === 'head' ? tableStart : tableStart + table.content.size, nodes.tableRow!.create({ part }, cells))
    return true
  }
  const places = table.children.flatMap((row, index) => (row.attrs.part === part ? [index] : []))
  if (places.length === 0 || places.length === table.childCount) return false
  removeRowsAt(tr, tableStart, places[0]!, places.at(-1)! + 1)
  return true
}

/**
 * Puts these contents into the cells from the selected one on, and adds the rows and columns that are missing. They stay
 * above the footer. `false` when the table would become too large.
 */
export const pasteCells = (contents: readonly (readonly Fragment[])[]): Command => (tr, { top, left, map: { width, height }, table, tableStart }) => {
  const foot = table.children.findIndex((row) => row.attrs.part === 'foot')
  const end = foot < 0 || top >= foot ? height : foot
  const columns = contents[0]?.length ?? 0
  const moreRows = Math.max(0, top + contents.length - end)
  const moreColumns = Math.max(0, left + columns - width)
  if (isTooLarge(height + moreRows, width + moreColumns)) return false
  if (moreRows > 0) insertRows(tr, gridAt(tr, tableStart), end, end - 1, moreRows)
  if (moreColumns > 0) insertColumns(tr, gridAt(tr, tableStart), width, width - 1, moreColumns)

  const grid = gridAt(tr, tableStart)
  // A joined cell gets everything that belongs into its places.
  const found = new Map<number, Fragment[]>()
  contents.forEach((line, row) => line.forEach((content, column) => {
    const cell = cellAt(grid, top + row, left + column)
    const others = found.get(cell)
    if (!others) found.set(cell, [content])
    else if (content.size > 0) others.push(content)
  }))
  const lineBreak = Fragment.from(tr.doc.type.schema.nodes[LINE_BREAK]!.create())
  // From behind, so that the places before stay the same.
  for (const [cell, parts] of [...found].sort(([one], [other]) => other - one)) {
    const start = tableStart + cell + 1
    const content = parts.reduce((before, part) => (before.size > 0 ? before.append(lineBreak).append(part) : part))
    tr.replaceWith(start, start + grid.table.nodeAt(cell)!.content.size, content)
  }
  const after = gridAt(tr, tableStart)
  const last = cellAt(after, top + contents.length - 1, left + columns - 1)
  tr.setSelection(TextSelection.create(tr.doc, tableStart + last + 1 + after.table.nodeAt(last)!.content.size))
  return true
}
