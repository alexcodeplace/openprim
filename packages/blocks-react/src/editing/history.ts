import { Extension, type Editor } from '@tiptap/core'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'

/** Letters belong to one step until somebody stops typing for this long, in milliseconds. */
const PAUSE = 1000

export const undoHistory = Extension.create({ name: 'undoHistory', addProseMirrorPlugins: () => [history({ newGroupDelay: PAUSE })] })

/** What comes next is an undo step of its own. */
export const endStep = ({ view }: Editor): void => view.dispatch(closeHistory(view.state.tr))

/** Stands for the letters of a field, from the first one until somebody is done. */
export interface TypingField {
  /** Undo or redo changed what was saved, so the letters in the field are old. */
  onUndo?(): void
}

/** What the last letter in a field did. The next one goes on with it when nothing else happened. */
interface Typed {
  readonly field: TypingField
  /** The history puts changes with the same one into one step. It would not join two changes of a setting by itself. */
  readonly step: object
  readonly time: number
  readonly doc: DocumentNode
}
const lastTyped = new WeakMap<Editor, Typed>()

let typing: { readonly field: TypingField; hasChanged: boolean } | null = null

function go(editor: Editor, command: typeof undo): boolean {
  const { state, view } = editor
  const isDone = command(state, view.dispatch)
  if (isDone) lastTyped.get(editor)?.field.onUndo?.()
  return isDone
}
export const undoLast = (editor: Editor): boolean => go(editor, undo)
export const redoLast = (editor: Editor): boolean => go(editor, redo)

/**
 * Runs what a field does with a letter that somebody typed there. Until they stop for a moment, all changes from the same
 * `field` are one undo step. Says whether the text changed.
 */
export function asTyping(field: TypingField, run: () => void): boolean {
  const now = { field, hasChanged: false }
  typing = now
  try {
    run()
  } finally {
    typing = null
  }
  return now.hasChanged
}

/** Runs a command as one undo step. `false` or `null` when it did nothing, or when a locked block stands in its way. Then nothing changed. */
export function change(editor: Editor, command: (tr: Transaction) => boolean): boolean
export function change<Result>(editor: Editor, command: (tr: Transaction) => Result): Result | null
export function change<Result>(editor: Editor, command: (tr: Transaction) => Result): Result | false | null {
  const { view } = editor
  const { state } = view
  const letter = typing
  const last = lastTyped.get(editor)
  const goesOn = letter && last && last.field === letter.field && last.doc === state.doc && Date.now() - last.time < PAUSE
  const tr = goesOn ? state.tr : closeHistory(state.tr)
  const result = command(tr)
  if (result === null || result === false || (!tr.docChanged && !tr.selectionSet)) return result
  const step = goesOn ? last.step : {}
  // Somebody who types in a field looks at the field, and not at the place in the text.
  view.dispatch(letter ? tr.setMeta('composition', step) : tr.scrollIntoView())
  if (!tr.docChanged) return result
  if (view.state.doc === state.doc) return typeof result === 'boolean' ? false : null
  if (letter) {
    letter.hasChanged = true
    lastTyped.set(editor, { field: letter.field, step, time: Date.now(), doc: view.state.doc })
  } else endStep(editor)
  return result
}

/** The same for a key. `true` as soon as the command knows what to do, also when a lock was in the way, so that nothing else answers the key. */
export function answer(editor: Editor, command: (tr: Transaction) => boolean): boolean {
  let isKnown = false
  change(editor, (tr) => {
    isKnown = command(tr)
    return isKnown
  })
  return isKnown
}
