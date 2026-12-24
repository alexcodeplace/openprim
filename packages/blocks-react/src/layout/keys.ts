import { Extension, type Editor } from '@tiptap/core'
import type { Node as DocumentNode, ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { BLOCK_GROUP, isBlock, isChildren, isField } from '../document/names'
import { enterBlock, selectBlocks } from '../editing/block-selection'
import { answer } from '../editing/history'
import { addItem, goToPanel, selectFirst } from './accordion'
import {
  ACCORDION, COLUMN, COLUMNS, GROUP, inside, ITEM, lineIn, PANEL, TAB_LIST, TAB_PANEL, TAB_PANELS, TABS,
} from './nodes'
import { shownTab, tabsAround } from './tabs'

/* Keys in and around the blocks for layout. Where a key means nothing of its own here, the editor answers it. */

/** What stands only in others of these blocks, and holds what people write. */
const PARTS: ReadonlySet<string> = new Set([COLUMN, PANEL, TAB_PANEL])
/** Between those and the block that somebody would call by its name. */
const INNER: ReadonlySet<string> = new Set([COLUMN, PANEL, ITEM, TAB_PANEL, TAB_PANELS])
const OUTER: ReadonlySet<string> = new Set([COLUMNS, ACCORDION, TABS])

/** The cursor in a text that stands in a block, and what is around that block. */
interface Line {
  readonly $at: ResolvedPos
  readonly block: DocumentNode
  readonly depth: number
  /** The node with the block and its neighbours. */
  readonly holder: DocumentNode
  readonly index: number
  /** The block that they stand in, if any. */
  readonly box: DocumentNode | null
}

function lineAt({ selection }: Transaction): Line | null {
  if (!(selection instanceof TextSelection) || !selection.empty) return null
  const $at = selection.$from
  if (!isField($at.parent)) return null
  const depth = $at.depth - 1
  return { $at, block: $at.node(depth), depth, holder: $at.node(depth - 1), index: $at.index(depth - 1), box: depth > 1 ? $at.node(depth - 2) : null }
}

/** Enter in the last line of a column or a tab, when that is empty: writing goes on below the whole block. */
function leave(tr: Transaction): boolean {
  const line = lineAt(tr)
  if (!line || !line.box || !PARTS.has(line.box.type.name)) return false
  const { $at, block, holder, index } = line
  if (block.type !== holder.type.contentMatch.defaultType || $at.parent.content.size > 0 || block.childCount > 1 || index < holder.childCount - 1) return false
  let depth = line.depth - 2
  while (depth > 2 && INNER.has($at.node(depth).type.name)) depth -= 2
  const outer = $at.node(depth - 1)
  const next = lineIn(outer.type)
  const after = $at.after(depth)
  if (!next || !outer.canReplaceWith($at.indexAfter(depth - 1), $at.indexAfter(depth - 1), next.type)) return false
  tr.insert(after, next)
  enterBlock(tr, after)
  // The only line stays, so that there is a place to write in.
  if (holder.childCount > 1) tr.delete($at.before(line.depth), $at.after(line.depth))
  return true
}

/** Whether the cursor stands behind everything that is in the block at this depth. */
function isAtEnd($at: ResolvedPos, depth: number): boolean {
  let isLast = $at.parentOffset === $at.parent.content.size
  $at.doc.nodesBetween($at.pos, $at.end(depth), (node, position) => {
    if (position >= $at.pos && (isBlock(node) || isField(node))) isLast = false
  })
  return isLast
}

/** Delete at the end of a column brings the blocks of the next one in, and at the end of a group it selects the group. */
function joinNext(tr: Transaction): boolean {
  const line = lineAt(tr)
  if (!line) return false
  const { $at } = line
  for (let depth = line.depth - 2; depth > 0; depth -= 2) {
    const box = $at.node(depth)
    const start = $at.before(depth)
    if (!isAtEnd($at, depth)) return false
    if (box.type.name === GROUP) {
      tr.setSelection(NodeSelection.create(tr.doc, start))
      return true
    }
    if (box.type.name === COLUMN) {
      const next = $at.node(depth - 1).maybeChild($at.index(depth - 1) + 1)
      const end = start + box.nodeSize
      if (next?.type.name === COLUMN) {
        tr.delete(end, end + next.nodeSize)
        tr.insert(end - 2, inside({ node: next, start: end }).map(({ node }) => node))
        tr.setSelection(TextSelection.create(tr.doc, $at.pos))
      } else if (depth > 2 && $at.node(depth - 2).type.name === COLUMNS) tr.setSelection(NodeSelection.create(tr.doc, $at.before(depth - 2)))
      return true
    }
    if (PARTS.has(box.type.name)) return true
    // A quote and the like have their own way.
    if (box.children.some((part) => isChildren(part) && (part.type.spec.content ?? '').split(/\W+/).includes(BLOCK_GROUP))) return false
  }
  return false
}

/** Backspace at the start of the first line does not break a group or a column open. */
function stay(tr: Transaction): boolean {
  const line = lineAt(tr)
  if (!line?.box || line.$at.parentOffset > 0 || line.index > 0 || line.$at.index(line.depth) > 0) return false
  if (PARTS.has(line.box.type.name) && line.holder.childCount > 1 && line.block.childCount === 1 && line.$at.parent.content.size === 0) {
    const start = line.$at.before(line.depth)
    tr.delete(start, start + line.block.nodeSize)
    enterBlock(tr, start)
    return true
  }
  return PARTS.has(line.box.type.name) || (line.box.type.name === GROUP && line.holder.childCount === 1)
}

/** At the edge of a line, columns, accordions and tabs beside it are selected. Their first text does not belong to the line. */
function selectBeside(tr: Transaction, isBack: boolean): boolean {
  const line = lineAt(tr)
  if (!line || line.$at.parent.content.size === 0) return false
  const { $at, depth, holder, index } = line
  const isAtEdge = isBack ? $at.parentOffset === 0 && $at.index(depth) === 0 : isAtEnd($at, depth)
  const beside = isAtEdge ? holder.maybeChild(isBack ? index - 1 : index + 1) : null
  if (!beside || !OUTER.has(beside.type.name)) return false
  const start = isBack ? $at.before(depth) - beside.nodeSize : $at.after(depth)
  selectBlocks(tr, start, start + beside.nodeSize)
  return true
}

/** From a selected block into it: to the first text, or to the first of its parts. */
function goInside(tr: Transaction): boolean {
  const { selection } = tr
  if (!(selection instanceof NodeSelection)) return false
  const box = { node: selection.node, start: selection.from }
  if (OUTER.has(box.node.type.name)) return selectFirst(tr, box)
  if (box.node.type.name !== GROUP && !INNER.has(box.node.type.name)) return false
  if (inside(box).length === 0) return false
  enterBlock(tr, box.start)
  return true
}

/** On a selected entry, Enter makes the next one, with a title that looks the same. */
const nextItem = (tr: Transaction): boolean => tr.selection instanceof NodeSelection && tr.selection.node.type.name === ITEM && addItem(tr)

/** Whether the cursor stands in the first text of a tab, with nothing before it there. */
function isFirstInTab($at: ResolvedPos): boolean {
  for (let depth = $at.depth - 1; depth > 0; depth -= 1) {
    if ($at.node(depth).type.name === TAB_PANEL) return true
    if ($at.index(depth) > 0) return false
  }
  return false
}

/** Into the name of the tab that is shown. */
function goToName({ state, view, isEditable }: Editor): boolean {
  const tabs = tabsAround(state.selection.$from)
  const element = tabs?.list && view.nodeDOM(tabs.list.start)
  const name = tabs && element instanceof HTMLElement ? element.querySelectorAll('input')[shownTab(state, tabs)] : undefined
  if (!isEditable || !name) return false
  name.focus()
  return true
}

/** The first command that has something to do. */
const run = (editor: Editor, ...commands: readonly ((tr: Transaction) => boolean)[]) => (): boolean => {
  if (!editor.isEditable) return false
  return commands.some((command) => answer(editor, command))
}

export const layoutKeys = Extension.create({
  name: 'layoutKeys',
  // Before the keys of the editor.
  priority: 200,

  addKeyboardShortcuts() {
    const { editor } = this
    const isRtl = () => getComputedStyle(editor.view.dom).direction === 'rtl'
    const enter = run(editor, goToPanel, nextItem, leave)
    const isOnNames = () => {
      const { selection } = editor.state
      return selection instanceof NodeSelection && selection.node.type.name === TAB_LIST
    }
    const isBelowNames = () => {
      const { selection } = editor.state
      return selection instanceof TextSelection && selection.empty && isFirstInTab(selection.$from) && editor.view.endOfTextblock('up')
    }
    const back = run(editor, stay, (tr) => selectBeside(tr, true))
    const forward = run(editor, joinNext, (tr) => selectBeside(tr, false))
    const go = run(editor, goInside)
    return {
      Enter: () => (isOnNames() && goToName(editor)) || enter(),
      ArrowUp: () => isBelowNames() && goToName(editor),
      // What a sign at the start of a line has just made of it goes first.
      Backspace: () => editor.isEditable && (editor.commands.undoInputRule() || back()),
      Delete: forward,
      ArrowDown: go,
      ArrowRight: () => !isRtl() && go(),
      ArrowLeft: () => isRtl() && go(),
    }
  },
})
