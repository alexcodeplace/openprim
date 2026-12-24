import type { Attributes } from '@openprim/blocks'
import type { Node as DocumentNode, NodeType, ResolvedPos, Schema } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import { childrenNodeName, isChildren, nodeName } from '../document/names'
import { enterBlock } from '../editing/block-selection'

/* The nodes of these blocks. The document gives a block that holds others one node for itself, and one in it for the others. */

export const COLUMNS = nodeName('core/columns')
export const COLUMN = nodeName('core/column')
export const GROUP = nodeName('core/group')
export const ACCORDION = nodeName('core/accordion')
export const ITEM = nodeName('core/accordion-item')
export const HEADING = nodeName('core/accordion-heading')
export const PANEL = nodeName('core/accordion-panel')
export const TABS = nodeName('core/tabs')
export const TAB_LIST = nodeName('core/tab-list')
export const TAB_PANELS = nodeName('core/tab-panels')
export const TAB_PANEL = nodeName('core/tab-panel')
export const SPACER = nodeName('core/spacer')
export const MORE = nodeName('core/more')

export const valuesIn = (node: DocumentNode): Attributes => (node.attrs.values ?? {}) as Attributes

/** What the value has at a name that holds an object, such as `layout`. */
export const objectAt = (values: Attributes, name: string): Attributes => {
  const value = values[name]
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Attributes) : {}
}

/** A new block with these blocks in it. */
export function boxOf(schema: Schema, name: string, values: Attributes, children: readonly DocumentNode[]): DocumentNode | null {
  const [type, holder] = [schema.nodes[nodeName(name)], schema.nodes[childrenNodeName(name)]]
  return type && holder ? type.create({ values, origin: null }, holder.create(null, children)) : null
}

/** The line that people write in, where this node may hold one. */
export const lineIn = (holder: NodeType): DocumentNode | null => holder.contentMatch.defaultType?.createAndFill() ?? null

/** A block and where it starts. */
export interface Found {
  readonly node: DocumentNode
  readonly start: number
}

/** The blocks directly in a block. */
export function inside({ node, start }: Found): Found[] {
  const found: Found[] = []
  node.forEach((part, offset) => {
    if (isChildren(part)) part.forEach((child, inner) => { found.push({ node: child, start: start + 1 + offset + 1 + inner }) })
  })
  return found
}

/** Whether a block of this kind stands anywhere in a text. */
export function holds(document: DocumentNode, name: string): boolean {
  let isThere = false
  document.descendants((node) => {
    isThere ||= node.type.name === name
    return !isThere && !node.inlineContent
  })
  return isThere
}

/** The nearest of these blocks around a position, or the one that starts there. */
export function around($at: ResolvedPos, ...names: readonly string[]): Found | null {
  if ($at.nodeAfter && names.includes($at.nodeAfter.type.name)) return { node: $at.nodeAfter, start: $at.pos }
  for (let depth = $at.depth; depth > 0; depth -= 1) {
    const node = $at.node(depth)
    if (names.includes(node.type.name)) return { node, start: $at.before(depth) }
  }
  return null
}

/** Puts the cursor into the first text of a block, and makes a line for it in an empty one. */
export function writeIn(tr: Transaction, start: number): void {
  const node = tr.doc.nodeAt(start)
  if (!node) return
  const text = Selection.findFrom(tr.doc.resolve(start), 1, true)
  const holder = node.lastChild
  if (!(text && text.from < start + node.nodeSize) && holder && isChildren(holder) && holder.childCount === 0) {
    const line = lineIn(holder.type)
    if (line) tr.insert(start + node.nodeSize - 2, line)
  }
  enterBlock(tr, start)
}
