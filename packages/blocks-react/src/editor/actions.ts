import type { Attributes, Block, Json } from '@openprim/blocks'
import { isMarkActive, type Editor } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state'
import { KEPT_TAG, type FormatName } from '../document/formats'
import { holdsBlocks } from '../document/names'
import { chosenBlocks, enterBlock, hasWholeBlocks, selectBlocks } from '../editing/block-selection'
import {
  addLine, changeLines, changeValues, clearBlocks, freshBlock, freshLine, groupBlocks, hasFixed, insertAt, insertBlocks, moveBlocks, removeBlocks, repeatBlocks,
  replaceBlock, turnInto, ungroupBlock,
} from '../editing/commands'
import { change, endStep } from '../editing/history'
import { chosenLock } from '../editing/locks'
import { lookFrom } from '../editing/look'
import { openClosed } from '../editing/loose'
import { keepCopied } from '../editing/safe'
import type { Asked } from '../editing/slash'
import { changeAt, textAt } from '../supports/values'
import type { BlockChoice, HostPattern } from '../types'
import type { Shell } from './shell'
import { SYNCED, titleOf, titleOfAll } from './titles'

/* What the buttons, menus and keys do: the command, and what a screen reader hears about it. */

const titleNow = (editor: Editor, { texts, words }: Shell) => titleOfAll(chosenBlocks(editor.state.selection).nodes, texts, words)

/** Says it when a part that its block needs was in the way. A lock says it itself. */
function sayWhy(editor: Editor, shell: Shell): void {
  if (hasFixed(shell.texts, chosenBlocks(editor.state.selection).nodes)) shell.say(shell.words.saidPart(titleNow(editor, shell)), true)
}

/** The same for blocks that somebody dragged. A lock on their place says nothing itself. */
export function sayWhyStuck({ texts, words, say }: Shell, selection: Selection): void {
  const { nodes } = chosenBlocks(selection)
  if (chosenLock(selection).move) say(words.saidLocked, true)
  else if (hasFixed(texts, nodes)) say(words.saidPart(titleOfAll(nodes, texts, words)), true)
}

export function move(editor: Editor, shell: Shell, direction: 'up' | 'down'): true {
  const { texts, words, say } = shell
  const title = titleNow(editor, shell)
  const moved = change(editor, (tr) => moveBlocks(tr, texts, direction))
  // Without an answer a lock was in the way, and that was said.
  if (!moved) return true
  if (moved.kind === 'locked') say(words.saidLocked, true)
  else if (moved.kind === 'fixed') say(words.saidPart(title), true)
  else if (moved.kind === 'moved') say((direction === 'up' ? words.saidMovedUp : words.saidMovedDown)(title, moved.place, moved.total))
  else if (moved.kind === 'out') say(words.saidMovedOut(title, titleOf(moved.box, texts, words)))
  else say((direction === 'up' ? words.saidStuckUp : words.saidStuckDown)(title))
  return true
}

export function remove(editor: Editor, shell: Shell): boolean {
  const title = titleNow(editor, shell)
  const isDone = change(editor, (tr) => removeBlocks(tr, shell.texts))
  if (isDone) shell.say(shell.words.saidRemoved(title))
  else sayWhy(editor, shell)
  return isDone
}

/** Backspace and Enter on several blocks leave one empty line. */
export function clear(editor: Editor, shell: Shell): boolean {
  const title = titleNow(editor, shell)
  const isDone = change(editor, (tr) => clearBlocks(tr, shell.texts))
  if (isDone) shell.say(shell.words.saidRemoved(title))
  else sayWhy(editor, shell)
  return isDone
}

export function repeat(editor: Editor, shell: Shell): boolean {
  const title = titleNow(editor, shell)
  const isDone = change(editor, (tr) => repeatBlocks(tr, shell.texts))
  if (isDone) shell.say(shell.words.saidRepeated(title))
  else sayWhy(editor, shell)
  return isDone
}

export function group(editor: Editor, { texts, words, say }: Shell, values?: Attributes): boolean {
  const isDone = change(editor, (tr) => groupBlocks(tr, texts, values))
  if (isDone) say(words.saidGrouped)
  return isDone
}

export function ungroup(editor: Editor, { texts, words, say }: Shell): boolean {
  const isDone = change(editor, (tr) => ungroupBlock(tr, texts))
  if (isDone) say(words.saidUngrouped)
  return isDone
}

export function turn(editor: Editor, shell: Shell, name: string): boolean {
  const isDone = change(editor, (tr) => turnInto(tr, shell.texts, name))
  if (isDone) shell.say(shell.words.saidTurnedInto(titleNow(editor, shell)))
  return isDone
}

/** A heading of this level, or a plain line with `null`. */
export function turnLines(editor: Editor, shell: Shell, level: number | null): boolean {
  const isDone = change(editor, (tr) => changeLines(tr, shell.texts, level))
  if (isDone) shell.say(shell.words.saidTurnedInto(level === null ? titleNow(editor, shell) : shell.words.headingOf(level)))
  return isDone
}

export function openUp(editor: Editor, shell: Shell): boolean {
  const isDone = change(editor, (tr) => openClosed(tr, shell.texts))
  if (isDone) shell.say(shell.words.saidTurnedInto(titleNow(editor, shell)))
  return isDone
}

export const add = (editor: Editor, { texts }: Shell, side: 'before' | 'after'): boolean => change(editor, (tr) => addLine(tr, texts, side))

/** An empty line at the end of the text, or of the block that holds others and starts at `holder`. */
export const addAtEnd = (editor: Editor, { texts }: Shell, holder?: number): boolean => change(editor, (tr) => {
  const parent = holder === undefined ? tr.doc : tr.doc.nodeAt(holder)
  const line = parent && freshLine(texts, tr, parent)
  if (!parent || !line) return false
  const end = holder === undefined ? parent.content.size : holder + 1 + parent.content.size
  const last = parent.lastChild
  if (last && texts.isEmptyLine(last)) {
    enterBlock(tr, end - last.nodeSize)
    return true
  }
  tr.insert(end, line)
  enterBlock(tr, end)
  return true
})

export function setValues(editor: Editor, position: number, next: { readonly [name: string]: Json | undefined }): void {
  change(editor, (tr) => changeValues(tr, position, next))
}

/** The nodes for a line of the list of blocks. */
export function nodesOfChoice(editor: Editor, { texts }: Shell, name: string, { values, fields, children }: BlockChoice): DocumentNode[] {
  const made = freshBlock(texts, editor.state.tr, name, { ...(values && { values }), ...(fields && { fields }), ...(children && { children }) })
  return made ? [made] : []
}

/** What `insert` can be told. */
export interface InsertPlace {
  /** Between two others. Without it, where the selected block is. */
  readonly at?: number | null
  /** Under the selected block, also when it is an empty line. */
  readonly isBelow?: boolean
  /** What somebody typed to find the block. It goes in the same step. */
  readonly asked?: Asked
}

/** Adds blocks, with the cursor in the first one. */
export function insert(editor: Editor, { texts, words, say }: Shell, nodes: readonly DocumentNode[], { at = null, isBelow = false, asked }: InsertPlace = {}): boolean {
  const position = change(editor, (tr) => {
    if (asked) tr.delete(asked.from, asked.to)
    const place = at === null ? insertBlocks(tr, texts, nodes, isBelow) : insertAt(tr, at, nodes) ? at : null
    if (place !== null) enterBlock(tr, place)
    return place
  })
  if (position === null) return false
  say(words.saidAdded(titleOfAll(nodes, texts, words)))
  return true
}

export function selectAt(editor: Editor, shell: Shell, position: number): void {
  change(editor, (tr) => tr.setSelection(NodeSelection.create(tr.doc, position)))
  shell.say(shell.words.saidSelected(titleNow(editor, shell)), true)
}

/** Every block from one to another that stands beside it. */
export function selectFrom(editor: Editor, shell: Shell, anchor: number, target: number): void {
  const endOf = (position: number) => position + (editor.state.doc.nodeAt(position)?.nodeSize ?? 0)
  change(editor, (tr) => selectBlocks(tr, Math.min(anchor, target), Math.max(endOf(anchor), endOf(target))))
  shell.say(shell.words.saidSelected(titleNow(editor, shell)), true)
}

/** First the text of the field, then all blocks beside it, then what is around them. */
export function selectMore(editor: Editor, shell: Shell): boolean {
  const { selection, doc } = editor.state
  const { $from, $to } = selection
  if (!hasWholeBlocks(selection) && $from.sameParent($to) && $from.parent.inlineContent && $from.parent.content.size > 0
    && !(selection.from === $from.start() && selection.to === $from.end())) {
    change(editor, (tr) => tr.setSelection(TextSelection.create(tr.doc, $from.start(), $from.end())))
    return true
  }
  const { parent, depth, from, to } = chosenBlocks(selection)
  const isAll = hasWholeBlocks(selection) && from === 0 && to === parent.childCount
  // Alone in a group, it stands for the group.
  if (depth > 0 && (isAll || parent.childCount === 1)) {
    selectAt(editor, shell, selection.$from.before(depth - 1))
    return true
  }
  if (isAll) return true
  const $start = doc.resolve(selection.from)
  const start = depth === 0 ? 0 : $start.start(depth)
  if (!holdsBlocks(parent) || parent.childCount === 0) return true
  change(editor, (tr) => selectBlocks(tr, start, start + parent.content.size))
  shell.say(shell.words.saidSelected(titleNow(editor, shell)), true)
  return true
}

/** Copies the selected blocks, as the keys do it. */
export function copy(editor: Editor, shell: Shell, isCut = false): void {
  const { view, state } = editor
  const { start, end, nodes } = chosenBlocks(state.selection)
  if (nodes.length === 0) return
  const title = titleNow(editor, shell)
  if (!hasWholeBlocks(state.selection)) change(editor, (tr) => selectBlocks(tr, start, end))
  view.focus()
  // The event of this command is answered in `clipboard.ts`. Only it can copy HTML and text at the same time.
  if (document.execCommand(isCut ? 'cut' : 'copy')) return
  const { doc, selection } = editor.state
  // A page without https has no `clipboard`, and that is a refusal, too.
  const writing = (async () => navigator.clipboard.writeText(keepCopied(shell.texts.codeOf(nodes))))()
  void writing.then(() => {
    if (editor.isDestroyed) return
    // By now something else can be selected.
    const isGone = isCut && editor.state.doc === doc && editor.state.selection.eq(selection) && change(editor, (tr) => removeBlocks(tr, shell.texts))
    shell.say(isGone ? shell.words.saidCut(title) : shell.words.saidCopied(title))
  }, () => shell.say(shell.words.saidCopyFailed))
}

/** Puts the code of the selected block into the clipboard, to take the look from. */
export function copyStyles(editor: Editor, shell: Shell): void {
  const { nodes } = chosenBlocks(editor.state.selection)
  const title = titleNow(editor, shell)
  void (async () => navigator.clipboard.writeText(keepCopied(shell.texts.codeOf(nodes))))()
    .then(() => shell.say(shell.words.saidStylesCopied(title)), () => shell.say(shell.words.saidCopyFailed))
}

/** Gives the selected blocks the look of the ones in the clipboard. One look is for all of them, several go one to one. */
export function pasteStyles(editor: Editor, shell: Shell): void {
  const { texts, words, say } = shell
  void (async () => navigator.clipboard.readText())().catch(() => null).then((code) => {
    if (editor.isDestroyed) return
    if (code === null) return say(words.saidPasteFailed)
    const looks = /<!--\s+wp:/.test(code) ? texts.nodesOf(code, editor.schema).filter((node) => texts.of(node)) : []
    if (looks.length === 0) return say(words.saidNoStyles)
    const title = titleNow(editor, shell)
    const isDone = change(editor, (tr) => {
      const { start, nodes } = chosenBlocks(tr.selection)
      let [position, isChanged] = [start, false]
      nodes.forEach((node, index) => {
        const known = texts.of(node)
        const look = looks[index % looks.length]!
        if (known) isChanged = changeValues(tr, position, lookFrom(known.type, node.attrs.values as Attributes, look.attrs.values as Attributes)) || isChanged
        position += node.nodeSize
      })
      return isChanged
    })
    if (isDone) say(words.saidStylesPasted(title))
  })
}

/** The same alignment for every selected block that has the setting. */
export function alignAll(editor: Editor, { texts }: Shell, changes: { readonly [name: string]: Json | undefined }): void {
  change(editor, (tr) => {
    const { start, nodes } = chosenBlocks(tr.selection)
    let position = start
    for (const node of nodes) {
      const values = texts.valuesOf(node)
      const path = values.textAlign === undefined ? ['style', 'typography', 'textAlign'] : ['textAlign']
      const textAlign = textAt({ style: changes.style ?? null }, 'style', 'typography', 'textAlign')
      if (texts.of(node)) changeValues(tr, position, 'align' in changes ? { align: changes.align } : changeAt(values, path, textAlign || undefined))
      position += node.nodeSize
    }
  })
}

/** Bold and the like, on or off, as a step of its own. */
export function toggleFormat(editor: Editor, { words, say }: Shell, format: FormatName): void {
  endStep(editor)
  editor.commands.toggleMark(format)
  endStep(editor)
  say((isMarkActive(editor.state, format) ? words.saidOn : words.saidOff)(words[format]), true)
}

/** WordPress has no button for it, and saves it as a style. */
export function toggleUnderline(editor: Editor, { words, say }: Shell): void {
  const { state } = editor
  const mark = state.schema.marks[KEPT_TAG]!.create({ tag: 'span', attributes: { style: 'text-decoration: underline;' } })
  const { $from, from, to, empty } = state.selection
  if (!$from.parent.type.allowsMarkType(mark.type)) return
  let isOn = true
  if (empty) isOn = mark.isInSet(state.storedMarks ?? $from.marks())
  else state.doc.nodesBetween(from, to, (node) => { if (node.isText && !mark.isInSet(node.marks)) isOn = false })
  endStep(editor)
  const { tr } = editor.state
  if (empty) editor.view.dispatch(isOn ? tr.removeStoredMark(mark) : tr.addStoredMark(mark))
  else editor.view.dispatch(isOn ? tr.removeMark(from, to, mark) : tr.addMark(from, to, mark))
  endStep(editor)
  say((isOn ? words.saidOff : words.saidOn)(words.underlined), true)
}

/** Turns a closed frame into blocks. */
export function openClosedAt(editor: Editor, shell: Shell, position: number): void {
  const isDone = change(editor, (tr) => {
    tr.setSelection(NodeSelection.create(tr.doc, position))
    return openClosed(tr, shell.texts)
  })
  shell.say(isDone ? shell.words.saidTurnedInto(titleNow(editor, shell)) : shell.words.saidStays)
}

/** Puts blocks in the place of a closed frame. */
export function replaceClosed(editor: Editor, shell: Shell, position: number, block: Block): void {
  const isDone = change(editor, (tr) => {
    replaceBlock(tr, shell.texts, position, (holder) => shell.texts.nodesFrom([block], editor.schema, holder))
    return tr.docChanged
  })
  if (isDone) shell.say(shell.words.saidTurnedInto(titleNow(editor, shell)))
}

/** Puts the content of a pattern in the place of the block that stands for it. */
export async function detach(editor: Editor, shell: Shell): Promise<void> {
  const { texts, words, host, say } = shell
  const { nodes: [node] } = chosenBlocks(editor.state.selection)
  if (!node || texts.nameOf(node) !== SYNCED) return
  const { ref } = texts.toBlock(node).attributes
  const pattern = (await host.patterns?.().catch((): readonly HostPattern[] => []))?.find(({ id }) => id !== undefined && id === ref)
  if (editor.isDestroyed) return
  const { start, nodes: [now] } = chosenBlocks(editor.state.selection)
  if (!pattern || now !== node) return say(words.saidDetachFailed)
  const isDone = change(editor, (tr) => {
    replaceBlock(tr, texts, start, (holder) => texts.nodesOf(pattern.content, editor.schema, holder))
    return true
  })
  if (isDone) say(words.saidDetached)
}
