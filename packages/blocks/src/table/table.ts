import { element, onlyElement, onlyElements, readClasses, readMarkup, type HtmlElement, type TagAttributes } from '../html/index.js'
import { markerValues, readSupports, writeSupports } from '../supports/index.js'
import { dress, olderSettings } from '../text/settings.js'
import type { Attributes, Block, BlockType, Support } from '../types.js'

/** A cell. `colspan` and `rowspan` are written as they stand in the markup. */
export type TableCell = {
  readonly content: string
  readonly tag: 'td' | 'th'
  readonly align?: string
  readonly scope?: string
  readonly colspan?: string
  readonly rowspan?: string
}

export type TableRow = { readonly cells: readonly TableCell[] }

/** The values with the rows of a table, and the elements they stand in, in their order. */
const PARTS = [['head', 'thead'], ['body', 'tbody'], ['foot', 'tfoot']] as const
export type TablePart = (typeof PARTS)[number][0]
export type TableRows = { readonly [part in TablePart]: readonly TableRow[] }

const ON_FIGURE = { supports: ['align', 'anchor', 'className', 'typography', 'spacing'] } satisfies { supports: Support[] }
const ON_TABLE = { supports: ['textAlign', 'color', 'border'] } satisfies { supports: Support[] }

const own = { style: undefined, class: 'wp-block-table' }
const FIXED = 'has-fixed-layout'
const CAPTION = 'wp-element-caption'
const CELL_ATTRIBUTES = new Set(['class', 'data-align', 'scope', 'colspan', 'rowspan'])

function cellOf({ name, attributes, inner }: HtmlElement): TableCell | null {
  if ((name !== 'td' && name !== 'th') || inner === null || Object.keys(attributes).some((one) => !CELL_ATTRIBUTES.has(one))) return null
  const { class: classes, 'data-align': said, ...others } = attributes
  const [first, ...more] = readClasses(classes)
  const align = said ?? /^has-text-align-([\w-]+)$/.exec(first ?? '')?.[1]
  if (more.length > 0 || (first !== undefined && first !== `has-text-align-${align}`)) return null
  return { content: inner, tag: name, ...(align && { align }), ...others }
}

function rowsOf(part: HtmlElement): TableRow[] | null {
  const isPlain = ({ attributes }: HtmlElement) => Object.keys(attributes).length === 0
  const rows = isPlain(part) ? onlyElements(part.nodes) : null
  const read = rows?.map((row) => {
    const cells = row.name === 'tr' && isPlain(row) ? onlyElements(row.nodes)?.map(cellOf) : undefined
    return cells?.every((cell) => cell !== null) ? { cells } : null
  })
  return read?.every((row) => row !== null) ? read : null
}

interface Found {
  /** The table itself when there is no figure around it. */
  readonly outer: HtmlElement
  readonly table: HtmlElement
  readonly rows: TableRows
  readonly caption: string
}

function find(block: Block): Found | null {
  const outer = onlyElement(readMarkup(block.parts))
  const inside = outer?.name === 'table' ? [outer] : outer?.name === 'figure' ? onlyElements(outer.nodes) : null
  const [table, caption, ...others] = inside ?? []
  if (!outer || table?.name !== 'table' || others.length > 0) return null
  if (caption && (caption.name !== 'figcaption' || caption.inner === null || Object.keys(caption.attributes).some((name) => name !== 'class'))) return null
  if (readClasses(caption?.attributes.class).some((name) => name !== CAPTION)) return null

  const parts = onlyElements(table.nodes)
  if (!parts) return null
  const rows: Record<TablePart, readonly TableRow[]> = { head: [], body: [], foot: [] }
  let last = -1
  for (const part of parts) {
    const at = PARTS.findIndex(([, tag]) => tag === part.name)
    const read = at > last ? rowsOf(part) : null
    if (!read) return null
    rows[PARTS[at]![0]] = read
    last = at
  }
  return { outer, table, rows, caption: caption?.inner ?? '' }
}

const isEmpty = (block: Block): boolean => block.children.length === 0 && block.parts.join('').trim() === ''

/** The rows in the values of a table. */
export const tableRows = (values: Attributes, part: TablePart): readonly TableRow[] => (values[part] ?? []) as unknown as readonly TableRow[]

function gridOf(values: Attributes): TagAttributes {
  const colored = writeSupports(['color', 'border'], values)
  const fixed = values.hasFixedLayout === false ? undefined : FIXED
  return writeSupports(['textAlign'], values, { ...colored, class: [colored.class, fixed].filter(Boolean).join(' ') })
}

const writeCell = ({ content, tag, align, scope, colspan, rowspan }: TableCell): string => (
  element(tag, { class: align && `has-text-align-${align}`, 'data-align': align, scope, colspan, rowspan }, content)
)

export const table: BlockType = {
  name: 'core/table',
  group: 'table',
  defaults: { hasFixedLayout: true },
  order: ['hasFixedLayout'],
  fields: ['caption'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  read(block) {
    if (isEmpty(block)) return { values: { ...block.attributes, head: [], body: [], foot: [] }, fields: { caption: '' }, children: [] }
    const found = find(block)
    return found && {
      values: { ...readSupports(this.supports, block.attributes, found.outer), ...found.rows },
      fields: { caption: found.caption },
      children: [],
    }
  },
  readOlder(block) {
    const found = find(block)
    if (!found) return null
    const { outer, table: grid, rows, caption } = found
    const isFixed = readClasses(grid.attributes.class).includes(FIXED)
    const fixed = isFixed ? FIXED : undefined
    const hasFigure = outer !== grid
    const values = hasFigure
      ? olderSettings(ON_FIGURE, block.attributes, outer, own)
      : olderSettings(this, block.attributes, outer, { class: [own.class, fixed].filter(Boolean).join(' ') })
    const inner = hasFigure ? olderSettings(ON_TABLE, markerValues(block.attributes, ['className']), grid, { class: fixed }) : {}
    // Classes of somebody's own have a place only on the outer element.
    if (!values || !inner || inner.className !== undefined) return null
    return { values: { ...values, hasFixedLayout: isFixed, ...rows }, fields: { caption }, children: [] }
  },
  write({ values, fields: { caption } }) {
    const attributes = markerValues(values, PARTS.map(([part]) => part))
    const inside = PARTS.map(([part, tag]) => {
      const rows = tableRows(values, part)
      return rows.length > 0 ? element(tag, {}, rows.map(({ cells }) => element('tr', {}, cells.map(writeCell).join(''))).join('')) : ''
    }).join('')
    if (!inside) return { attributes, parts: [] }
    const grid = element('table', gridOf(values), inside)
    return { attributes, parts: [element('figure', dress(ON_FIGURE, values, own), grid + (caption ? element('figcaption', { class: CAPTION }, caption) : ''))] }
  },
}
