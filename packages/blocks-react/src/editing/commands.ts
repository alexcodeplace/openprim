import type { Attributes, BlockContent, BlockType, Json } from '@openprim/blocks'
import { Fragment, type Node as DocumentNode, type NodeType } from '@tiptap/pm/model'
import { NodeSelection, Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { BlockDocument } from '../document/block-document'
import { closedBlock } from '../document/closed'
import { CLOSED, GUEST_GROUP, holdsBlocks, isChildren, isField, nodeName } from '../document/names'
import { same } from '../document/same'
import { BlockSelection, chosenBlocks, enterBlock, selectBlocks } from './block-selection'
import { chosenLock, innerLockAt } from './locks'

/* What can be done with whole blocks. Every function changes a transaction, and says whether it did. */

export const GROUP = 'core/group'

export const hasWords = (block: DocumentNode): boolean => block.children.some((part) => isField(part) && part.content.size > 0)

/**
 * Whether a block belongs into this place. An item belongs into a list. A text can have one in a group all the same, and
 * there it can get neighbours of its kind. It only comes into another group when somebody turns it into one.
 */
export function takes(parent: DocumentNode, type: NodeType): boolean {
  if (parent.type.contentMatch.matchType(type) === null) return false
  const isAtHome = type.spec.group !== GUEST_GROUP || (parent.type.spec.content ?? '').split(/\W+/).includes(type.name)
  return isAtHome || parent.children.some((child) => child.type === type)
}

/** HTML in no block. WordPress does not take a block that has some beside its children. */
export const isLoose = (node: DocumentNode): boolean => node.type.name === CLOSED && closedBlock(node).name === null

export const accepts = (parent: DocumentNode, from: number, to: number, nodes: readonly DocumentNode[]): boolean => (
  parent.canReplace(from, to, Fragment.from(nodes)) && nodes.every((node) => takes(parent, node.type) && !(isChildren(parent) && isLoose(node)))
)

/** A new block as somebody expects it: a list has its first item. */
export function freshBlock(texts: BlockDocument, tr: Transaction, name: string, content: Partial<BlockContent> = {}): DocumentNode | null {
  const { schema } = tr.doc.type
  const type = texts.find(name)?.type
  if (!type) return null
  const children = content.children ?? texts.find(name)?.choices[0].children
  const made = texts.create(name, { ...content, ...(children && { children }) }, schema)
  const holder = made?.lastChild
  if (!made || !holder || !isChildren(holder) || holder.childCount > 0 || type.fields.length > 0 || !Array.isArray(type.children)) return made
  const offered = (type.children as readonly string[]).filter((inner) => texts.find(inner)?.isOffered !== false)
  const child = offered.map((inner) => freshBlock(texts, tr, inner)).find((inner) => inner !== null)
  return child ? made.copy(Fragment.from(holder.copy(Fragment.from(child)))) : made
}

/** An empty block to write in, of the kind that may stand in this place. */
export function freshLine(texts: BlockDocument, tr: Transaction, parent: DocumentNode): DocumentNode | null {
  const names = [...(texts.writing ? [texts.writing.type.name] : []), ...texts.blocks.filter(({ type, isOffered }) => type.parents && isOffered !== false).map(({ type }) => type.name)]
  for (const name of names) {
    const made = freshBlock(texts, tr, name)
    if (made && takes(parent, made.type)) return made
  }
  return null
}

/** The part of the text that goes when some blocks go: a list without items goes, too. */
export function rangeWithout(texts: BlockDocument, document: DocumentNode, start: number, end: number): { from: number; to: number } {
  let [from, to] = [start, end]
  let $from = document.resolve(from)
  while ($from.depth > 0 && to - from === $from.parent.content.size) {
    const around = $from.node(-1)
    if (texts.of(around)?.type.children === 'any' || hasWords(around)) break
    from = $from.before(-1)
    to = from + around.nodeSize
    $from = document.resolve(from)
  }
  return { from, to }
}

function selectAgain(tr: Transaction, selection: Selection, by: number): void {
  const [anchor, head] = [selection.anchor + by, selection.head + by]
  if (selection instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, selection.from + by))
  else if (selection instanceof BlockSelection) tr.setSelection(BlockSelection.create(tr.doc, anchor, head))
  else tr.setSelection(TextSelection.create(tr.doc, anchor, head))
}

export type Moved =
  | { readonly kind: 'moved'; readonly place: number; readonly total: number }
  /** Out of a block that it was the first or the last one in. */
  | { readonly kind: 'out'; readonly box: DocumentNode }
  | { readonly kind: 'stuck' }
  | { readonly kind: 'locked' }
  /** A part that its block needs. */
  | { readonly kind: 'fixed' }

/** Whether one of them is a part that its block needs. */
export const hasFixed = (texts: BlockDocument, nodes: readonly DocumentNode[]): boolean => nodes.some((node) => texts.of(node)?.isFixed)

/** Moves the selected blocks past their neighbour. At the edge of a group they go out of it. */
export function moveBlocks(tr: Transaction, texts: BlockDocument, direction: 'up' | 'down'): Moved {
  const { selection } = tr
  if (chosenLock(selection).move) return { kind: 'locked' }
  const { parent, depth, from, to, start, end, nodes } = chosenBlocks(selection)
  if (hasFixed(texts, nodes)) return { kind: 'fixed' }
  const isUp = direction === 'up'
  const other = nodes.length > 0 ? parent.maybeChild(isUp ? from - 1 : to) : null
  if (other) {
    if (isUp) tr.replaceWith(start - other.nodeSize, end, [...nodes, other])
    else tr.replaceWith(start, end + other.nodeSize, [other, ...nodes])
    selectAgain(tr, selection, isUp ? -other.nodeSize : other.nodeSize)
    return { kind: 'moved', place: isUp ? from : from + 2, total: parent.childCount }
  }

  const $start = tr.doc.resolve(start)
  for (let at = depth - 1; at >= 0 && nodes.length > 0; at -= 1) {
    const outer = $start.node(at)
    const index = $start.index(at) + (isUp ? 0 : 1)
    if (!holdsBlocks(outer) || !accepts(outer, index, index, nodes)) continue
    const box = $start.node(at + 1)
    const place = isUp ? $start.before(at + 1) : $start.after(at + 1)
    const old = rangeWithout(texts, tr.doc, start, end)
    const before = tr.steps.length
    tr.insert(place, nodes)
    const moved = tr.mapping.slice(before)
    tr.delete(moved.map(old.from, 1), moved.map(old.to, -1))
    selectAgain(tr, selection, tr.mapping.slice(before + 1).map(place, 1) - start)
    return { kind: 'out', box }
  }
  return { kind: 'stuck' }
}

export function removeBlocks(tr: Transaction, texts: BlockDocument): boolean {
  const { start, end, nodes } = chosenBlocks(tr.selection)
  if (nodes.length === 0 || hasFixed(texts, nodes)) return false
  const { from, to } = rangeWithout(texts, tr.doc, start, end)
  if (from === 0 && to === tr.doc.content.size) {
    const line = freshLine(texts, tr, tr.doc)
    if (line) tr.replaceWith(from, to, line)
    else tr.delete(from, to)
  } else tr.delete(from, to)
  tr.setSelection(Selection.near(tr.doc.resolve(from), from > 0 ? -1 : 1))
  return true
}

/** Puts an empty line in the place of the selected blocks. */
export function clearBlocks(tr: Transaction, texts: BlockDocument): boolean {
  const { parent, start, end, nodes } = chosenBlocks(tr.selection)
  const line = freshLine(texts, tr, parent)
  if (!line || nodes.length === 0 || hasFixed(texts, nodes)) return false
  tr.replaceWith(start, end, line)
  enterBlock(tr, start)
  return true
}

/** The same blocks once more, below. */
export function repeatBlocks(tr: Transaction, texts: BlockDocument): boolean {
  const { parent, to, start, end, nodes } = chosenBlocks(tr.selection)
  if (nodes.length === 0 || hasFixed(texts, nodes) || !accepts(parent, to, to, nodes)) return false
  tr.insert(end, nodes)
  selectBlocks(tr, end, end + (end - start))
  return true
}

/**
 * Adds blocks below the selected one, or in its place when that is an empty line and `isBelow` does not say otherwise.
 * Where they may not stand, they go below the nearest block around that stands where they may. Returns where they went.
 */
export function insertBlocks(tr: Transaction, texts: BlockDocument, nodes: readonly DocumentNode[], isBelow = false): number | null {
  if (nodes.length === 0) return null
  const { parent, from, to, start, end, nodes: [first, second] } = chosenBlocks(tr.selection)
  if (!isBelow && first && !second && texts.isEmptyLine(first) && accepts(parent, from, to, nodes) && !chosenLock(tr.selection).insert) {
    tr.replaceWith(start, end, nodes)
    return start
  }
  const $end = tr.doc.resolve(end)
  for (let depth = $end.depth; depth >= 0; depth -= 1) {
    const holder = $end.node(depth)
    const index = $end.indexAfter(depth)
    if (!holdsBlocks(holder) || !accepts(holder, index, index, nodes) || innerLockAt($end, depth) !== false) continue
    const position = depth === $end.depth ? end : $end.after(depth + 1)
    tr.insert(position, nodes)
    return position
  }
  return null
}

/** Adds blocks between two others. */
export function insertAt(tr: Transaction, position: number, nodes: readonly DocumentNode[]): boolean {
  const $at = tr.doc.resolve(position)
  if (nodes.length === 0 || !accepts($at.parent, $at.index(), $at.index(), nodes)) return false
  tr.insert(position, nodes)
  return true
}

/** A new line before or after the selected blocks, with the cursor in it. */
export function addLine(tr: Transaction, texts: BlockDocument, side: 'before' | 'after'): boolean {
  const { parent, start, end } = chosenBlocks(tr.selection)
  const line = freshLine(texts, tr, parent)
  if (!line) return false
  const position = side === 'before' ? start : end
  tr.insert(position, line)
  enterBlock(tr, position)
  return true
}

export const withChildren = (block: DocumentNode, children: readonly DocumentNode[]): DocumentNode =>
  block.copy(Fragment.from(block.children.map((part) => (isChildren(part) ? part.copy(Fragment.from(children)) : part))))

/** `values` say which kind of group it is, such as a row. */
export function groupBlocks(tr: Transaction, texts: BlockDocument, values: Attributes = texts.find(GROUP)?.choices[0].values ?? {}): boolean {
  const { parent, from, to, start, end, nodes } = chosenBlocks(tr.selection)
  const group = texts.create(GROUP, { values }, tr.doc.type.schema)
  const holder = group?.children.find(isChildren)
  if (!group || nodes.length === 0 || nodes.some(isLoose) || !holder?.type.validContent(Fragment.from(nodes)) || !parent.canReplaceWith(from, to, group.type)) return false
  const made = withChildren(group, nodes)
  tr.replaceWith(start, end, made)
  tr.setSelection(NodeSelection.create(tr.doc, start))
  return true
}

/** Takes the box away and leaves what stood in it. */
export function ungroupBlock(tr: Transaction, texts: BlockDocument): boolean {
  const { parent, from, to, start, end, nodes: [block, second] } = chosenBlocks(tr.selection)
  const children = block?.children.find(isChildren)?.children ?? []
  if (!block || second || children.length === 0 || texts.of(block)?.type.children !== 'any' || hasWords(block) || !accepts(parent, from, to, children)) return false
  tr.replaceWith(start, end, children)
  selectBlocks(tr, start, start + children.reduce((size, child) => size + child.nodeSize, 0))
  return true
}

/** Two lists that were made from two paragraphs are one list, and so are two quotes. */
function joined(texts: BlockDocument, nodes: readonly DocumentNode[]): DocumentNode[] {
  const result: DocumentNode[] = []
  for (const node of nodes) {
    const before = result.at(-1)
    const [holder, more] = [before?.children.find(isChildren), node.children.find(isChildren)]
    if (before && holder && more && before.type === node.type
      && !hasWords(before) && !hasWords(node) && same(before.attrs.values, node.attrs.values)) {
      result[result.length - 1] = withChildren(before, [...holder.children, ...more.children])
    } else result.push(node)
  }
  return result
}

/** Another block with the same settings. The lock was meant for one of them. */
export const asNew = (block: DocumentNode): DocumentNode => {
  const { lock: _, ...values } = block.attrs.values as Attributes
  return block.type.create({ values, origin: null }, block.content)
}

/** New blocks for a part of the text. */
interface Turned {
  readonly from: number
  readonly to: number
  readonly nodes: readonly DocumentNode[]
  /** Where the first one stands that somebody asked for. */
  readonly start: number
}

/**
 * Splits what holds the chosen blocks, such as a list around some items, so that others can stand in their place. A list
 * becomes two. An item around it keeps its words and what stood before, and what stood behind comes out of it. So
 * everything stays in its order.
 */
function splitAround({ selection }: Transaction, made: readonly DocumentNode[]): Turned | null {
  const { depth, from, to } = chosenBlocks(selection)
  const { $from } = selection
  let [first, last] = [from, to]
  let ahead: readonly DocumentNode[] = []
  let behind = made
  for (let at = depth; at >= 2; at -= 2) {
    const [holder, box, outer] = [$from.node(at), $from.node(at - 1), $from.node(at - 2)]
    const [kept, rest] = [[...holder.children.slice(0, first), ...ahead], holder.children.slice(last)]
    const hasField = box.children.some(isField)
    ahead = kept.length > 0 || hasField ? [withChildren(box, kept)] : []
    if (rest.length > 0) behind = [...behind, ...(hasField ? rest : [ahead.length > 0 ? asNew(withChildren(box, rest)) : withChildren(box, rest)])]
    first = $from.index(at - 2)
    last = first + 1
    const nodes = [...ahead, ...behind]
    if (!accepts(outer, first, last, nodes)) continue
    const start = $from.before(at - 1)
    return { from: start, to: start + box.nodeSize, nodes, start: start + ahead.reduce((size, node) => size + node.nodeSize, 0) }
  }
  return null
}

/** Whether the block may stand here, when it belongs somewhere inside of certain others. `around` has what is around the place. */
export const hasAncestor = ({ ancestors }: BlockType, around: readonly DocumentNode[]): boolean => (
  !ancestors || ancestors.some((name) => around.some((node) => node.type.name === nodeName(name)))
)

function turned(texts: BlockDocument, tr: Transaction, name: string): Turned | null {
  const { parent, depth, from, to, start, end, nodes } = chosenBlocks(tr.selection)
  const type = texts.find(name)?.type
  if (type && !hasAncestor(type, Array.from({ length: depth + 1 }, (_, at) => tr.selection.$from.node(at)))) return null
  const made = nodes.map((node) => texts.of(node)?.turnsInto?.[name]?.(texts.toBlock(node), nodes.length) ?? null)
  if (made.length === 0 || made.some((blocks) => blocks === null)) return null
  const result = joined(texts, texts.nodesFrom(made.flatMap((blocks) => blocks ?? []), tr.doc.type.schema))
  if (result.length === 0) return null
  if (accepts(parent, from, to, result)) return { from: start, to: end, nodes: result, start }
  return nodes.every((node) => texts.of(node)?.turnsOut) ? splitAround(tr, result) : null
}

/** The names of the blocks that the selected ones can become. */
export function turnChoices(tr: Transaction, texts: BlockDocument): string[] {
  const names = new Set(chosenBlocks(tr.selection).nodes.flatMap((node) => Object.keys(texts.of(node)?.turnsInto ?? {})))
  return [...names].filter((name) => texts.find(name) !== undefined && turned(texts, tr, name) !== null)
}

export function turnInto(tr: Transaction, texts: BlockDocument, name: string): boolean {
  const { selection } = tr
  const made = turned(texts, tr, name)
  if (!made) return false
  tr.replaceWith(made.from, made.to, made.nodes)
  enterBlock(tr, made.start)
  // The cursor stays at the same letter.
  const { $from } = tr.selection
  if (selection instanceof TextSelection && tr.selection instanceof TextSelection) {
    tr.setSelection(TextSelection.create(tr.doc, $from.start() + Math.min(selection.$from.parentOffset, $from.parent.content.size)))
  }
  return true
}

/**
 * Puts blocks in the place of one. What may not stand there is kept in a closed frame, so that nothing gets lost. `read`
 * makes the nodes, for a place anywhere or for this one.
 */
export function replaceBlock(tr: Transaction, texts: BlockDocument, position: number, read: (holder?: NodeType) => readonly DocumentNode[]): void {
  const now = tr.doc.nodeAt(position)
  if (!now) return
  const $at = tr.doc.resolve(position)
  const free = read()
  const nodes = accepts($at.parent, $at.index(), $at.index() + 1, free) ? free : read($at.parent.type)
  const line = nodes.length === 0 && $at.parent.childCount === 1 ? freshLine(texts, tr, $at.parent) : null
  const next = line ? [line] : nodes
  tr.replaceWith(position, position + now.nodeSize, next)
  if (next.length > 0) selectBlocks(tr, position, position + next.reduce((size, one) => size + one.nodeSize, 0))
}

const HEADING = 'core/heading'

/** Makes headings of the selected lines, or plain lines with `null`. The selection stays as it is. */
export function changeLines(tr: Transaction, texts: BlockDocument, level: number | null): boolean {
  const { writing } = texts
  const name = level === null ? writing?.type.name : HEADING
  if (name === undefined || !texts.find(name)) return false
  const { selection } = tr
  const { start, nodes } = chosenBlocks(selection)
  const lines = new Set([HEADING, writing?.type.name])
  let [position, isChanged] = [start, false]
  for (const node of nodes) {
    if (lines.has(texts.nameOf(node) ?? undefined)) {
      if (texts.nameOf(node) !== name) {
        tr.setSelection(NodeSelection.create(tr.doc, position))
        isChanged = turnInto(tr, texts, name) || isChanged
      }
      const now = tr.doc.nodeAt(position)!
      if (level !== null && texts.nameOf(now) === HEADING && texts.valuesOf(now).level !== level) isChanged = changeValues(tr, position, { level }) || isChanged
    }
    position += tr.doc.nodeAt(position)!.nodeSize
  }
  if (!isChanged) return false
  if (selection instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, start))
  else if (selection instanceof BlockSelection) tr.setSelection(BlockSelection.create(tr.doc, selection.anchor, selection.head))
  else tr.setSelection(TextSelection.create(tr.doc, selection.anchor, selection.head))
  return true
}

/** New values for some settings of a block. `undefined` takes one away. */
export function changeValues(tr: Transaction, position: number, change: { readonly [name: string]: Json | undefined }): boolean {
  const node = tr.doc.nodeAt(position)
  if (!node || !('values' in node.attrs)) return false
  const values: Record<string, Json> = { ...(node.attrs.values as Attributes) }
  for (const [name, value] of Object.entries(change)) {
    if (value === undefined) delete values[name]
    else values[name] = value
  }
  if (same(values, node.attrs.values)) return false
  tr.setNodeAttribute(position, 'values', values)
  return true
}
