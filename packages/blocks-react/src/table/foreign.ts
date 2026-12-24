import { openBlock, readBlocks } from '@openprim/blocks'
import { table as tableType, type TableCell, type TablePart, type TableRow, type TableRows } from '@openprim/blocks/table'
import { copiedHtml, MARKER } from '../editing/clipboard'
import { isLine, trimmedLine, readPage, readTabs } from '../editing/foreign'
import { pastedCode } from '../editing/safe'
import type { EditorBlock } from '../types'
import { gridOf } from './grid'
import { TABLE } from './node'

/* Tables from other pages and from spreadsheets. Looks and unsafe addresses are gone from them already. */

/** Everything in an element as one text. A cell elsewhere can hold paragraphs, lists and other tables. */
function wordsOf(element: Element): string {
  // Not the page: there, a picture would load before anybody has pasted it.
  const { ownerDocument } = element
  const lines = [ownerDocument.createElement('div')]
  const add = (node: Node) => {
    if (isLine(node)) {
      lines.at(-1)!.append(node.cloneNode(true))
      return
    }
    if (!(node instanceof Element)) return
    lines.push(ownerDocument.createElement('div'))
    node.childNodes.forEach(add)
    lines.push(ownerDocument.createElement('div'))
  }
  element.childNodes.forEach(add)
  return lines
    .map((line) => trimmedLine(line.innerHTML))
    .filter((line) => line.replaceAll('&nbsp;', '').trim() !== '')
    .join('<br>')
}

const cellOf = (cell: HTMLTableCellElement): TableCell => {
  const scope = cell.getAttribute('scope')
  return {
    content: wordsOf(cell),
    tag: cell.localName === 'th' ? 'th' : 'td',
    ...(scope && { scope }),
    ...(cell.colSpan > 1 && { colspan: String(cell.colSpan) }),
    ...(cell.rowSpan > 1 && { rowspan: String(cell.rowSpan) }),
  }
}

const rowsOf = (rows: Iterable<HTMLTableRowElement> = []): TableRow[] => [...rows].map(({ cells }) => ({ cells: [...cells].map(cellOf) })).filter(({ cells }) => cells.length > 0)

/** `null` for a single cell, which is no table but only words, and for a table that is too large. */
function rowsIn(table: HTMLTableElement): TableRows | null {
  const head = rowsOf(table.tHead?.rows)
  const body = [...table.tBodies].flatMap(({ rows }) => rowsOf(rows))
  const foot = rowsOf(table.tFoot?.rows)
  if ([...head, ...body, ...foot].reduce((count, { cells }) => count + cells.length, 0) < 2) return null
  // Many pages have the titles of the columns in a row like every other one.
  const isTitle = head.length === 0 && body.length > 1 && body[0]!.cells.every(({ tag, rowspan }) => tag === 'th' && !rowspan)
  const grid = gridOf(isTitle ? { head: body.slice(0, 1), body: body.slice(1), foot } : { head, body, foot })
  if (!grid) return null
  // A joined cell that reached out of the table ends with it.
  const partOf = (part: TablePart): TableRow[] => grid.filter((row) => row.part === part).map(({ cells }) => ({
    cells: cells.filter(({ isMissing }) => !isMissing).map(({ cell: { content, tag, scope }, colspan, rowspan }) => ({
      content, tag, ...(scope && { scope }), ...(colspan > 1 && { colspan: String(colspan) }), ...(rowspan > 1 && { rowspan: String(rowspan) }),
    })),
  }))
  return { head: partOf('head'), body: partOf('body'), foot: partOf('foot') }
}

export const fromTable: NonNullable<EditorBlock['fromElement']> = (element) => {
  const table = element.localName === 'table' ? element : element.localName === 'figure' ? element.querySelector(':scope > table') : null
  const rows = table && rowsIn(table as HTMLTableElement)
  if (!rows) return null
  const caption = (table as HTMLTableElement).caption ?? element.querySelector(':scope > figcaption')
  return { values: rows, fields: { caption: caption ? wordsOf(caption) : '' }, children: [] }
}

/** The rows that go into the cells of another table. `null` when something else was copied, too. */
export function copiedRows(data: DataTransfer): TableRows | null {
  const html = copiedHtml(data)
  const text = data.getData('text/plain')
  const code = html || text
  const blocks = MARKER.test(code) ? readBlocks(pastedCode(code)).filter(({ name }) => name !== null) : []
  if (blocks.length > 0) return blocks.length === 1 && blocks[0]!.name === TABLE ? (openBlock(tableType, blocks[0]!)?.values as TableRows | undefined) ?? null : null
  const page = readPage(html || (readTabs(text, 1) ?? ''))
  const table = page.querySelector('table')
  return table && page.textContent?.trim() === table.textContent?.trim() ? rowsIn(table) : null
}
