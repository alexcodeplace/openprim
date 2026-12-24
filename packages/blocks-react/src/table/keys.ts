import { closeBlock, writeBlocks } from '@openprim/blocks'
import { table as tableType } from '@openprim/blocks/table'
import { Extension, type Editor } from '@tiptap/core'
import { Fragment } from '@tiptap/pm/model'
import { NodeSelection, Plugin, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { cellAround, CellSelection, deleteCellSelection, goToNextCell, isInTable, nextCell } from '@tiptap/pm/tables'
import { readInline, writeInline } from '../document/inline'
import { childrenNodeName, fieldNodeName, LINE_BREAK, nodeName } from '../document/names'
import { chosenBlocks, enterBlock, isAcross, selectBlocks } from '../editing/block-selection'
import { change, endStep } from '../editing/history'
import { keepCopied } from '../editing/safe'
import { addLastRow, inTable, pasteCells } from './edit'
import { copiedRows } from './foreign'
import { contentsOf } from './grid'
import { savedRows, TABLE } from './node'

type Arrow = 'up' | 'down' | 'left' | 'right'

const isRtl = ({ view }: Editor): boolean => getComputedStyle(view.dom).direction === 'rtl'

/** Whether everything that is selected stands in one table. */
const isInCells = (state: EditorState): boolean => isInTable(state) && !isAcross(state.selection)

/** Down, or on in the direction of the text, from a selected block to its first words. */
const enterSelected = (editor: Editor, key: Arrow, block: string): boolean => {
  const { selection } = editor.state
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== nodeName(block)) return false
  if (key !== 'down' && key !== (isRtl(editor) ? 'left' : 'right')) return false
  if (selection.node.content.size === 0) {
    // A new table has only the fields for its size.
    const field = (editor.view.nodeDOM(selection.from) as HTMLElement | null)?.querySelector('input')
    field?.focus()
    return Boolean(field)
  }
  change(editor, (tr) => enterBlock(tr, selection.from))
  return true
}

/** From cell to cell, or with Shift over them. */
function goOn(editor: Editor, key: Arrow, isMore: boolean): boolean {
  const { state, view } = editor
  const { selection } = state
  if (!isMore && enterSelected(editor, key, TABLE)) return true
  if (!isInCells(state)) return false
  const isDownOrUp = key === 'down' || key === 'up'
  const step = key === 'down' || key === (isRtl(editor) ? 'left' : 'right') ? 1 : -1
  const isSeveral = selection instanceof CellSelection
  // Within the words of a cell, the browser knows best.
  if (!isSeveral && ((!isMore && !selection.empty) || !view.endOfTextblock(key))) return false
  const $cell = isSeveral ? selection.$headCell : cellAround(selection.$head)!
  const $next = nextCell($cell, isDownOrUp ? 'vert' : 'horiz', step)

  if (isMore) {
    if (!$next) return isSeveral
    const $anchor = isSeveral ? selection.$anchorCell : cellAround(selection.$anchor)!
    change(editor, (tr) => tr.setSelection(new CellSelection($anchor, $next)))
    return true
  }
  if (isSeveral) {
    change(editor, (tr) => tr.setSelection(TextSelection.create(tr.doc, $cell.pos + 1)))
    return true
  }
  const { start, end } = chosenBlocks(selection)
  if (isDownOrUp) {
    if (!$next && step > 0) return false
    change(editor, (tr) => {
      if (!$next) selectBlocks(tr, start, end)
      else tr.setSelection(TextSelection.create(tr.doc, step > 0 ? $next.pos + 1 : $next.pos + $next.nodeAfter!.nodeSize - 1))
    })
    return true
  }
  // The first cell of the next row comes after the last one of this row.
  const beside = Selection.findFrom(state.doc.resolve(step > 0 ? $cell.pos + $cell.nodeAfter!.nodeSize : $cell.pos), step, true)
  if (!beside || beside.from <= start || beside.to >= end) return false
  change(editor, (tr) => tr.setSelection(beside))
  return true
}

/** Empties the selected cells, as one undo step. `false` when none is selected as a whole. */
function emptyCells(editor: Editor): boolean {
  const { state, view } = editor
  if (!(state.selection instanceof CellSelection)) return false
  endStep(editor)
  deleteCellSelection(editor.state, view.dispatch)
  endStep(editor)
  return true
}

/** Backspace and Delete stay in their cell. */
function erase(editor: Editor, isBack: boolean): boolean {
  const { state } = editor
  if (!isInTable(state)) return false
  if (emptyCells(editor)) return true
  const { $from, empty } = state.selection
  return empty && $from.parentOffset === (isBack ? 0 : $from.parent.content.size)
}

/** The selected cells for the clipboard: a table of their own, and lines with a tab between the cells for everything else. */
function copiedCells(selection: CellSelection): { readonly html: string; readonly text: string } {
  const { content } = selection.content()
  // All of a table comes as the table, and a part of it as rows.
  const rows = content.firstChild?.type.name === 'table' ? content.firstChild.children : content.content
  return {
    html: writeBlocks([closeBlock(tableType, { values: savedRows(rows, writeInline), fields: { caption: '' }, children: [] })]),
    text: rows.map((row) => row.children.map((cell) => cell.textBetween(0, cell.content.size, ' ', ' ')).join('\t')).join('\n'),
  }
}

export const tableKeys = Extension.create({
  name: 'tableKeys',
  // Before the keys that every block has.
  priority: 200,

  addKeyboardShortcuts() {
    const { editor } = this
    const lineBreak = () => {
      const { state } = editor
      if (!isInCells(state)) return false
      if (!(state.selection instanceof CellSelection)) change(editor, (tr) => tr.replaceSelectionWith(state.schema.nodes[LINE_BREAK]!.create(), true))
      return true
    }
    const next = (step: 1 | -1) => () => goToNextCell(step)(editor.state, editor.view.dispatch)
    const arrow = (key: Arrow, isMore = false) => () => goOn(editor, key, isMore)
    const back = () => erase(editor, true)
    const onwards = () => erase(editor, false)
    return {
      Enter: lineBreak,
      'Shift-Enter': lineBreak,
      Tab: () => next(1)() || inTable(editor, addLastRow),
      'Shift-Tab': next(-1),
      Backspace: back,
      'Mod-Backspace': back,
      Delete: onwards,
      'Mod-Delete': onwards,
      ArrowUp: arrow('up'),
      ArrowDown: arrow('down'),
      ArrowLeft: arrow('left'),
      ArrowRight: arrow('right'),
      'Shift-ArrowUp': arrow('up', true),
      'Shift-ArrowDown': arrow('down', true),
      'Shift-ArrowLeft': arrow('left', true),
      'Shift-ArrowRight': arrow('right', true),
    }
  },

  addProseMirrorPlugins() {
    const { editor } = this
    const take = (event: ClipboardEvent, isCut: boolean): boolean => {
      const { selection } = editor.state
      if (!(selection instanceof CellSelection) || !event.clipboardData) return false
      const { html, text } = copiedCells(selection)
      event.preventDefault()
      event.clipboardData.clearData()
      event.clipboardData.setData('text/html', keepCopied(html))
      event.clipboardData.setData('text/plain', text)
      if (isCut && editor.isEditable) emptyCells(editor)
      return true
    }
    return [new Plugin({
      props: {
        handleDOMEvents: {
          copy: (_, event) => take(event, false),
          cut: (_, event) => take(event, true),
          paste(_, event) {
            const { state, isEditable } = editor
            if (!isEditable || !event.clipboardData || !isInCells(state)) return false
            const rows = copiedRows(event.clipboardData)
            const contents = rows ? contentsOf(rows).map((row) => row.map((html) => Fragment.from(readInline(html, state.schema)))) : []
            if (contents.length === 0 || !inTable(editor, pasteCells(contents))) return false
            event.preventDefault()
            return true
          },
        },
      },
    })]
  },
})

const BUTTONS = 'core/buttons'

export const buttonKeys = Extension.create({
  name: 'buttonKeys',
  priority: 200,

  addKeyboardShortcuts() {
    const { editor } = this
    /** Two buttons are never joined, because one of them would lose its address. */
    const stay = (isBack: boolean) => () => {
      const { $from, empty } = editor.state.selection
      const { parent, parentOffset, depth } = $from
      if (!empty || parent.type.name !== fieldNodeName('core/button', 'text') || parent.content.size === 0) return false
      if (parentOffset !== (isBack ? 0 : parent.content.size)) return false
      if (!isBack && $from.node(depth - 2).type.name === childrenNodeName(BUTTONS)) {
        change(editor, (tr) => tr.setSelection(NodeSelection.create(tr.doc, $from.before(depth - 3))))
      }
      return true
    }
    return {
      Backspace: stay(true),
      'Mod-Backspace': stay(true),
      Delete: stay(false),
      'Mod-Delete': stay(false),
      ArrowDown: () => enterSelected(editor, 'down', BUTTONS),
      ArrowLeft: () => enterSelected(editor, 'left', BUTTONS),
      ArrowRight: () => enterSelected(editor, 'right', BUTTONS),
    }
  },
})
