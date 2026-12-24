import { Extension, type Editor } from '@tiptap/core'
import { keydownHandler } from '@tiptap/pm/keymap'
import { NodeSelection, Plugin, Selection, type Transaction } from '@tiptap/pm/state'
import { LINE_BREAK } from '../document/names'
import { BlockSelection, chosenBlocks, enterBlock, hasWholeBlocks, isAcross, selectBlocks } from '../editing/block-selection'
import { addLine } from '../editing/commands'
import { answer, change, redoLast, undoLast } from '../editing/history'
import { chosenLock } from '../editing/locks'
import { eraseAcross, fieldKind, joinAfter, joinBefore, splitLine } from '../editing/writing'
import * as actions from './actions'
import { isMac, keysOf, type KeyAct } from './key-names'
import { removeLink } from './LinkDialog'
import type { Shell } from './shell'
import { titleOfAll } from './titles'

/** Lets the cursor go on from selected blocks: to the neighbour, or with Shift over it. */
function step(editor: Editor, shell: Shell, isBack: boolean, isMore: boolean): boolean {
  const { selection, doc } = editor.state
  if (!hasWholeBlocks(selection)) return false
  const { texts, words, say } = shell
  const { start, end } = chosenBlocks(selection)
  if (!isMore) {
    change(editor, (tr) => {
      const next = isBack ? doc.resolve(start).nodeBefore : doc.resolve(end).nodeAfter
      if (next) enterBlock(tr, isBack ? start - next.nodeSize : end, isBack ? 'end' : 'start')
      else {
        const near = Selection.findFrom(doc.resolve(isBack ? start : end), isBack ? -1 : 1)
        if (near) tr.setSelection(near)
      }
    })
    return true
  }
  const [anchor, head] = selection instanceof BlockSelection ? [selection.anchor, selection.head] : isBack ? [end, start] : [start, end]
  const $head = doc.resolve(head)
  const next = isBack ? $head.nodeBefore : $head.nodeAfter
  if (!next) return true
  const target = head + (isBack ? -next.nodeSize : next.nodeSize)
  change(editor, (tr) => {
    // The last one of them stays selected, and then the other end moves.
    if (target === anchor) tr.setSelection(BlockSelection.between(doc, isBack ? anchor + (doc.resolve(anchor).nodeAfter?.nodeSize ?? 0) : anchor - (doc.resolve(anchor).nodeBefore?.nodeSize ?? 0), anchor))
    else tr.setSelection(BlockSelection.between(doc, anchor, target))
  })
  say(words.saidSelected(titleOfAll(chosenBlocks(editor.state.selection).nodes, texts, words)), true)
  return true
}

/** What a key does. `false` leaves it to the browser. */
type Act = (editor: Editor, shell: Shell) => boolean
const always = (act: (editor: Editor, shell: Shell) => unknown): Act => (editor, shell) => {
  act(editor, shell)
  return true
}

const history = (command: (editor: Editor) => boolean, said: 'saidUndone' | 'saidRedone') => always((editor, { words, say }) => {
  if (command(editor)) say(words[said])
})
const dialog = (kind: 'rename' | 'hide') => always((editor, { texts, openDialog }) => {
  const { start, nodes: [node, second] } = chosenBlocks(editor.state.selection)
  if (node && !second && texts.of(node)) openDialog({ kind, position: start })
})

type Acts = { readonly [act in KeyAct]?: Act }

const HISTORY_ACTS: Acts = {
  undo: history(undoLast, 'saidUndone'),
  redo: history(redoLast, 'saidRedone'),
}

/** Keys about the selected blocks. They also work while the focus is in a toolbar or in the overview. */
const BLOCK_ACTS: Acts = {
  ...HISTORY_ACTS,
  moveUp: always((editor, shell) => actions.move(editor, shell, 'up')),
  moveDown: always((editor, shell) => actions.move(editor, shell, 'down')),
  repeat: always(actions.repeat),
  remove: always(actions.remove),
  addBefore: always((editor, shell) => actions.add(editor, shell, 'before')),
  addAfter: always((editor, shell) => actions.add(editor, shell, 'after')),
  // One block has it in the menu. The browser keeps the key then.
  group: (editor, shell) => chosenBlocks(editor.state.selection).nodes.length > 1 && always(actions.group)(editor, shell),
  pasteStyles: always(actions.pasteStyles),
  rename: dialog('rename'),
  hide: dialog('hide'),
  plainText: always((editor, shell) => actions.turnLines(editor, shell, null)),
}

const EDITOR_ACTS: Acts = {
  tools: always((_, shell) => shell.focusTools()),
  shortcuts: always((_, shell) => shell.openDialog({ kind: 'shortcuts' })),
  code: always((_, shell) => shell.toggleCode()),
  overview: always((_, shell) => shell.togglePanel('overview')),
  settings: always((_, shell) => shell.togglePanel('settings')),
  nextPart: always((_, shell) => shell.goToPart(false)),
  partBefore: always((_, shell) => shell.goToPart(true)),
}

/** With Shift some browsers name the big letter, and Windows gives no other hint when Control and Alt are pressed, too. */
const spellings = (key: string): string[] => (/Shift-.*[a-z]$/.test(key) && /-[a-z]$/.test(key) ? [key, `${key.slice(0, -1)}${key.at(-1)!.toUpperCase()}`] : [key])

function bindings(acts: Acts, run: (act: Act) => boolean): Record<string, () => boolean> {
  return Object.fromEntries((Object.entries(acts) as [KeyAct, Act][]).flatMap(([name, act]) =>
    keysOf(name).flatMap(spellings).map((key) => [key, () => run(act)])))
}
const headings = (run: (act: Act) => boolean) => Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) =>
  [`Shift-Alt-${level}`, () => run(always((editor, shell) => actions.turnLines(editor, shell, level)))]))

type KeyHandler = (event: KeyboardEvent) => boolean

/** For the keys outside of the text. `before` can select what they are about. */
export function blockKeyHandler(editor: Editor, shell: Shell, before?: () => void): KeyHandler {
  const run = (act: Act) => {
    before?.()
    return act(editor, shell)
  }
  const handle = keydownHandler({ ...bindings(BLOCK_ACTS, run), ...headings(run) })
  return (event) => handle(editor.view, event)
}

const handlerFor = (acts: Acts) => (editor: Editor, shell: Shell): KeyHandler => {
  const handle = keydownHandler(bindings(acts, (act) => act(editor, shell)))
  return (event) => handle(editor.view, event)
}
export const editorKeyHandler = handlerFor(EDITOR_ACTS)

/** For a field that saves every letter. The browser would only take back what stands in it, and not what is saved. */
export const fieldKeyHandler = handlerFor(HISTORY_ACTS)

/** Backspace or Delete, by `join`. */
function erase(editor: Editor, shell: Shell, join: typeof joinBefore): boolean {
  const { selection } = editor.state
  if (hasWholeBlocks(selection)) {
    if (chosenBlocks(selection).nodes.length > 1) actions.clear(editor, shell)
    else actions.remove(editor, shell)
    return true
  }
  const { texts } = shell
  return editor.commands.undoInputRule() || answer(editor, (tr) => (isAcross(tr.selection) ? eraseAcross(tr, texts) : join(tr, texts)))
}

/** An input method writes whatever the editor says. It gets a line of its own, so that it does not take the place of whole blocks. */
function makeRoom(tr: Transaction, texts: Shell['texts']): boolean {
  if (isAcross(tr.selection)) return eraseAcross(tr, texts)
  if (!hasWholeBlocks(tr.selection)) return false
  if (!chosenLock(tr.selection).insert && addLine(tr, texts, 'after')) return true
  const near = Selection.findFrom(tr.selection.$from, 1, true) ?? Selection.findFrom(tr.selection.$to, -1, true)
  if (near) tr.setSelection(near)
  return near !== null
}

export const blockKeys = (shell: () => Shell) => Extension.create({
  name: 'blockKeys',

  // When the last letter of a text goes, Tiptap takes its line out of the groups that it is in, and they are gone.
  dispatchTransaction({ transaction, next }) {
    next(transaction.setMeta('preventClearDocument', true))
  },

  addKeyboardShortcuts() {
    const { editor } = this
    const run = (command: (tr: Transaction, texts: Shell['texts']) => boolean) => () => answer(editor, (tr) => command(tr, shell().texts))
    const isWhole = () => hasWholeBlocks(editor.state.selection)
    const countOf = () => chosenBlocks(editor.state.selection).nodes.length
    const clear = () => {
      actions.clear(editor, shell())
      return true
    }
    const back = () => erase(editor, shell(), joinBefore)
    const onwards = () => erase(editor, shell(), joinAfter)
    const now = (act: Act) => act(editor, shell())
    const format = (name: 'bold' | 'italic' | 'strikethrough' | 'inlineCode'): Act => always((_, current) => actions.toggleFormat(editor, current, name))
    return {
      Enter: () => (isWhole() ? (countOf() > 1 ? clear() : always((_, current) => actions.add(editor, current, 'after'))(editor, shell())) : run(splitLine)()),
      'Shift-Enter': run((tr, texts) => {
        const kind = fieldKind(tr.selection.$from, texts)
        if (!tr.selection.$from.parent.inlineContent || kind?.plain) return false
        if (eraseAcross(tr, texts, false)) return true
        if (kind?.lines) tr.insertText('\n')
        else tr.replaceSelectionWith(tr.doc.type.schema.nodes[LINE_BREAK]!.create(), true)
        return true
      }),
      // Every key with which Tiptap deletes in its own way.
      Backspace: back,
      'Mod-Backspace': back,
      'Shift-Backspace': back,
      Delete: onwards,
      'Mod-Delete': onwards,
      ...(isMac() ? { 'Alt-Backspace': back, 'Ctrl-h': back, 'Ctrl-d': onwards, 'Alt-d': onwards, 'Alt-Delete': onwards, 'Ctrl-Alt-Backspace': onwards } : {}),
      ArrowUp: () => step(editor, shell(), true, false),
      ArrowDown: () => step(editor, shell(), false, false),
      ArrowLeft: () => step(editor, shell(), shell().dir === 'ltr', false),
      ArrowRight: () => step(editor, shell(), shell().dir === 'rtl', false),
      'Shift-ArrowUp': () => step(editor, shell(), true, true),
      'Shift-ArrowDown': () => step(editor, shell(), false, true),
      ...bindings({
        ...BLOCK_ACTS,
        leaveText: always((_, current) => current.leaveText()),
        selectMore: always(actions.selectMore),
        bold: format('bold'),
        italic: format('italic'),
        underline: always(actions.toggleUnderline),
        strikethrough: format('strikethrough'),
        inlineCode: format('inlineCode'),
        link: always((_, current) => current.openLink()),
        removeLink: always(() => removeLink(editor)),
        hardSpace: () => {
          if (isWhole()) return true
          return run((tr, texts) => {
            eraseAcross(tr, texts)
            tr.insertText('\u00a0')
            return true
          })()
        },
      }, now),
      ...headings(now),
    }
  },

  addProseMirrorPlugins() {
    const { editor } = this
    return [new Plugin({
      props: {
        handleTextInput(view, from, to, typed) {
          const { selection } = view.state
          // A letter must not take the place of a whole block.
          if (hasWholeBlocks(selection)) return true
          shell().setWriting(true)
          if (isAcross(selection)) {
            change(editor, (tr) => {
              eraseAcross(tr, shell().texts)
              tr.insertText(typed)
            })
            return true
          }
          // Two brackets ask for a page of the app.
          const { $from } = selection
          if (typed !== '[' || from !== to || !shell().host.findLinks || $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc').at(-1) !== '[') return false
          view.dispatch(view.state.tr.insertText(typed, from, to))
          shell().openLink(true)
          return true
        },
        handleDOMEvents: {
          compositionstart(view) {
            if (view.editable) change(editor, (tr) => makeRoom(tr, shell().texts))
            return false
          },
          // From a menu of the browser, or from the keyboard of a phone.
          beforeinput(view, event) {
            const { selection } = view.state
            if (!view.editable || !event.cancelable || !/^delete(?:Content|Word|SoftLine|HardLine)/.test(event.inputType)) return false
            if (!isAcross(selection) && !hasWholeBlocks(selection)) return false
            event.preventDefault()
            return erase(editor, shell(), joinBefore)
          },
        },
        handleClickOn(view, _position, node, start, event, isDirect) {
          // Between the texts of a block, a click means the block itself.
          if (!isDirect || !(event.target instanceof Element) || !event.target.closest('[data-block], [data-closed]') || !view.editable) return false
          if (node.inlineContent || !('origin' in node.attrs) || event.target.closest('[data-field], button, input, select, textarea')) return false
          if (event.shiftKey) selectTo(editor, start)
          else view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, start)))
          return true
        },
      },
    })]
  },
})

/** Selects from the block the cursor is in to the one somebody clicks with Shift. */
export function selectTo(editor: Editor, position: number): void {
  const { start, end, depth } = chosenBlocks(editor.state.selection)
  const $to = editor.state.doc.resolve(position)
  if ($to.depth !== depth || !$to.sameParent(editor.state.doc.resolve(start))) return
  change(editor, (tr) => selectBlocks(tr, Math.min(start, position), Math.max(end, position + ($to.nodeAfter?.nodeSize ?? 0))))
}
