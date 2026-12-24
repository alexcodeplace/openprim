import type { Attributes } from '@openprim/blocks'
import { Extension } from '@tiptap/core'
import { Fragment, type Node as DocumentNode } from '@tiptap/pm/model'
import { TextSelection, type Selection, type Transaction } from '@tiptap/pm/state'
import { childrenNodeName, nodeName } from '../document/names'
import { chosenBlocks, hasWholeBlocks, selectBlocks } from '../editing/block-selection'
import { answer } from '../editing/history'

const LIST = nodeName('core/list')
const ITEMS = childrenNodeName('core/list')
const ITEM = nodeName('core/list-item')

const sizeOf = (nodes: readonly DocumentNode[]): number => nodes.reduce((size, node) => size + node.nodeSize, 0)

function listOf({ type: { schema } }: DocumentNode, values: Attributes, items: readonly DocumentNode[]): DocumentNode {
  return schema.nodes[LIST]!.create({ values, origin: null }, schema.nodes[ITEMS]!.create(null, items))
}

const withItems = (list: DocumentNode, items: readonly DocumentNode[]): DocumentNode => list.copy(Fragment.from(list.firstChild!.copy(Fragment.from(items))))

/** An item with more items below it. They go to the end of the list that it has. */
function withMore(item: DocumentNode, items: readonly DocumentNode[], values: Attributes): DocumentNode {
  const lists = item.lastChild!
  const last = lists.lastChild
  const next = last?.type.name === LIST
    ? [...lists.children.slice(0, -1), withItems(last, [...last.firstChild!.children, ...items])]
    : [...lists.children, listOf(item, values, items)]
  return item.copy(Fragment.from([item.firstChild!, lists.copy(Fragment.from(next))]))
}

/** Selects the same items or letters as before, after they moved from `start` to `place`. */
function follow(tr: Transaction, selection: Selection, start: number, place: number, size: number): void {
  const { anchor, head } = selection
  if (hasWholeBlocks(selection)) selectBlocks(tr, place, place + size)
  else tr.setSelection(TextSelection.create(tr.doc, anchor + place - start, head + place - start))
}

/** The chosen items become a list in the item above them. */
export function indentItems(tr: Transaction): boolean {
  const { selection } = tr
  const { parent, depth, from, start, end, nodes } = chosenBlocks(selection)
  const above = parent.type.name === ITEMS && from > 0 ? parent.child(from - 1) : null
  if (above?.type.name !== ITEM) return false
  const hasList = above.lastChild!.lastChild?.type.name === LIST
  const { ordered } = selection.$from.node(depth - 1).attrs.values as Attributes
  tr.delete(start, end)
  // Behind the last item of its list, or behind its text.
  if (hasList) tr.insert(start - 4, nodes)
  else tr.insert(start - 2, listOf(parent, ordered === true ? { ordered } : {}, nodes))
  follow(tr, selection, start, hasList ? start - 4 : start, sizeOf(nodes))
  return true
}

/** The chosen items stand below the item that they were in. What stood behind them in the same list comes along, in the last one. */
export function outdentItems(tr: Transaction): boolean {
  const { selection } = tr
  const { $from } = selection
  const { parent, depth, from, to, start, nodes } = chosenBlocks(selection)
  if (parent.type.name !== ITEMS || depth < 4 || $from.node(depth - 3).type.name !== ITEM) return false
  const [list, outer] = [$from.node(depth - 1), $from.node(depth - 3)]
  const [kept, behind] = [parent.children.slice(0, from), parent.children.slice(to)]
  const last = nodes.at(-1)!
  if (behind.length > 0 && last.type.name !== ITEM) return false
  const moved = behind.length > 0 ? [...nodes.slice(0, -1), withMore(last, behind, list.attrs.values as Attributes)] : nodes

  const lists = outer.lastChild!
  const at = $from.index(depth - 2)
  const left = [...lists.children.slice(0, at), ...(kept.length > 0 ? [withItems(list, kept)] : []), ...lists.children.slice(at + 1)]
  const above = outer.copy(Fragment.from([outer.firstChild!, lists.copy(Fragment.from(left))]))
  const position = $from.before(depth - 3)
  tr.replaceWith(position, position + outer.nodeSize, [above, ...moved])
  follow(tr, selection, start, position + above.nodeSize, sizeOf(moved))
  return true
}

/** Tab only means the item when the cursor stands before its first letter, or when whole items are selected. */
const isAboutItems = (selection: Selection): boolean => (
  hasWholeBlocks(selection) || !selection.$from.sameParent(selection.$to) || (selection.empty && selection.$from.parentOffset === 0)
)

/** Where Tab changes nothing, it goes on to the next control as everywhere. */
export const listKeys = Extension.create({
  name: 'listKeys',
  addKeyboardShortcuts() {
    const { editor } = this
    const run = (move: (tr: Transaction) => boolean) => () => editor.isEditable && isAboutItems(editor.state.selection) && answer(editor, move)
    return { Tab: run(indentItems), 'Shift-Tab': run(outdentItems) }
  },
})
