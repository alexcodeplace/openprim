import type { Attributes } from '@openprim/blocks'
import type { TableCell as SavedCell, TablePart, TableRow as SavedRow } from '@openprim/blocks/table'
import { Node } from '@tiptap/core'
import { TableCell } from '@tiptap/extension-table/cell'
import { TableHeader } from '@tiptap/extension-table/header'
import { TableRow } from '@tiptap/extension-table/row'
import { Table } from '@tiptap/extension-table/table'
import type { DOMOutputSpec, Fragment, Node as DocumentNode } from '@tiptap/pm/model'
import { fieldNodeName } from '../document/names'
import type { BlockNode } from '../types'
import { gridOf, type GridRow } from './grid'

/* A table is a figure with the rows and a caption in it. The rows of its header and footer stand between the others, and say
   themselves which part they belong to. */

export const TABLE = 'core/table'
const CAPTION = fieldNodeName(TABLE, 'caption')

const kept = (value: unknown) => ({ default: value, rendered: false })
const cell = (tag: 'td' | 'th') => ({
  content: 'inline*',
  addAttributes: () => ({
    colspan: kept(1),
    rowspan: kept(1),
    align: kept(null),
    scope: kept(null),
    /** The two spans as the markup has them. They can reach out of the table. */
    spans: kept(null),
    /** The saved row ends before this cell. */
    isMissing: kept(false),
  }),
  renderHTML: ({ node: { attrs } }: { node: DocumentNode }): DOMOutputSpec => [tag, {
    colspan: attrs.colspan > 1 ? attrs.colspan : null, rowspan: attrs.rowspan > 1 ? attrs.rowspan : null, scope: attrs.scope, 'data-align': attrs.align,
  }, 0],
})

const nodes = (title: string): BlockNode['nodes'] => [
  Node.create({
    name: 'tableBlock',
    content: `(table ${CAPTION})?`,
    renderHTML: ({ node }) => ['figure', { 'data-fixed': (node.attrs.values as Attributes).hasFixedLayout === false ? null : '' }, 0],
  }),
  // Its own keys and its own drawing are for a table that stands in the text by itself.
  Table.extend({ addKeyboardShortcuts: () => ({}), renderHTML: () => ['table', ['tbody', 0]] }).configure({ View: null }),
  TableRow.extend({ addAttributes: () => ({ part: kept('body') }), renderHTML: ({ node }) => ['tr', { 'data-part': node.attrs.part }, 0] }),
  TableCell.extend(cell('td')),
  TableHeader.extend(cell('th')),
  Node.create({
    name: CAPTION,
    content: 'inline*',
    selectable: false,
    renderHTML: () => ['div', { 'data-field': 'caption', role: 'group', 'aria-label': title }, 0],
  }),
]

/** The texts as they were read. What nobody changed is written with the same characters. */
const read = new WeakMap<Fragment, string>()

type SavedRows = Record<TablePart, readonly SavedRow[]>
type Spans = Pick<SavedCell, 'colspan' | 'rowspan'>

/** Whether the saved rows open as these ones. */
function isShownAs(saved: SavedRows, rows: readonly DocumentNode[]): boolean {
  const grid = gridOf(saved)
  return grid?.length === rows.length && grid.every(({ cells }, index) => {
    const row = rows[index]!
    return cells.length === row.childCount && cells.every(({ colspan, rowspan }, at) => {
      const { attrs } = row.child(at)
      return attrs.colspan === colspan && attrs.rowspan === rowspan
    })
  })
}

/** The rows of a table for its values. */
export function savedRows(rows: readonly DocumentNode[], writeInline: (node: DocumentNode) => string): SavedRows {
  const spansOf = ({ colspan, rowspan }: DocumentNode['attrs']): Spans => ({
    ...(colspan > 1 && { colspan: String(colspan) }), ...(rowspan > 1 && { rowspan: String(rowspan) }),
  })
  const cellOf = (node: DocumentNode, spans: Spans): SavedCell => {
    const { align, scope } = node.attrs
    return {
      content: read.get(node.content) ?? writeInline(node),
      tag: node.type.name === 'tableHeader' ? 'th' : 'td',
      ...(align && { align }),
      ...(scope && { scope }),
      ...spans,
    }
  }
  const save = (areSpansRead: boolean, isFull: boolean): SavedRows => {
    const partOf = (part: TablePart) => rows.filter((row) => row.attrs.part === part).map((row) => {
      const cells = [...row.children]
      // A short row stays one until somebody writes behind its end.
      while (!isFull && cells.at(-1)?.attrs.isMissing && cells.at(-1)!.content.size === 0) cells.pop()
      return { cells: cells.map((node) => cellOf(node, (areSpansRead && node.attrs.spans as Spans | null) || spansOf(node.attrs))) }
    })
    return { head: partOf('head'), body: partOf('body'), foot: partOf('foot') }
  }
  // As it was read, as long as that is still the same table.
  return [save(true, false), save(false, false)].find((saved) => isShownAs(saved, rows)) ?? save(false, true)
}

const emptyCell = { cell: { content: '', tag: 'td' }, left: 0, colspan: 1, rowspan: 1 } as const
/** For a caption without rows, which would get lost. */
const NEW: readonly GridRow[] = [0, 1].map(() => ({ part: 'body', cells: [emptyCell, emptyCell] }))

export const tableNode = (title: string): BlockNode => ({
  nodes: nodes(title),
  toContent({ values, fields }, { schema, readInline }) {
    const make = (name: string, attributes: Attributes | null, html: string) => {
      const node = schema.nodes[name]!.create(attributes, readInline(html))
      if (node.content.size > 0) read.set(node.content, html)
      return node
    }
    const saved = gridOf(values)
    const caption = make(CAPTION, null, fields.caption ?? '')
    // Only a caption is no table, so one that is too large stays closed.
    if (!saved) return [caption]
    if (saved.length === 0 && !fields.caption) return []
    const rows = (saved.length > 0 ? saved : NEW).map(({ part, cells }) => schema.nodes.tableRow!.create({ part }, cells.map(({ cell: { content, tag, align = null, scope = null, ...spans }, colspan, rowspan, isMissing = false }) => (
      make(tag === 'th' ? 'tableHeader' : 'tableCell', { align, scope, colspan, rowspan, spans, isMissing }, content)
    ))))
    return [schema.nodes.table!.create(null, rows), caption]
  },
  fromNode(node, { writeInline }) {
    const [table, caption] = node.children
    return {
      values: { ...(node.attrs.values as Attributes), ...savedRows(table?.children ?? [], writeInline) },
      fields: { caption: caption ? read.get(caption.content) ?? writeInline(caption) : '' },
      children: [],
    }
  },
})
