import { Button, Field, Input } from '@openprim/ui-primitives'
import { Extension, type Editor } from '@tiptap/core'
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { ReactRenderer } from '@tiptap/react'
import { useRef, useState, type RefObject } from 'react'
import { fieldNodeName, nodeName } from '../document/names'
import { change } from '../editing/history'
import { useFirstField } from '../embed/first-field'
import { TABLE } from './node'
import type { TableBlockTexts } from './texts'

/* A table without rows asks for its size, in the place where the rows will stand. */

const MOST_ROWS = 200
const MOST_COLUMNS = 50

const isCount = (typed: string, most: number): boolean => {
  const count = Number(typed)
  return Number.isInteger(count) && count >= 1 && count <= most
}

function addCells(tr: Transaction, position: number, rows: number, columns: number): void {
  const { nodes } = tr.doc.type.schema
  const row = nodes.tableRow!.create(null, Array.from({ length: columns }, () => nodes.tableCell!.create()))
  tr.insert(position + 1, [nodes.table!.create(null, Array.from({ length: rows }, () => row)), nodes[fieldNodeName(TABLE, 'caption')]!.create()])
  // Behind the starts of the block, the table, the row and the cell.
  tr.setSelection(TextSelection.create(tr.doc, position + 4))
}

interface SizeFormProps {
  readonly words: TableBlockTexts
  readonly editor: Editor
  /** Where the block stands now. */
  position(): number | undefined
}

function SizeForm({ words, editor, position }: SizeFormProps) {
  const [rows, setRows] = useState('2')
  const [columns, setColumns] = useState('2')
  const [isChecked, setChecked] = useState(false)
  const first = useRef<HTMLInputElement>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const leave = useFirstField(first, { editor, position }, true)
  const add = () => {
    setChecked(true)
    const at = position()
    if (at === undefined || !isCount(rows, MOST_ROWS) || !isCount(columns, MOST_COLUMNS)) return
    change(editor, (tr) => addCells(tr, at, Number(rows), Number(columns)))
    editor.view.focus()
  }
  const field = (label: string, value: string, most: number, onValueChange: (typed: string) => void, ref?: RefObject<HTMLInputElement | null>) => (
    <Field label={label} {...(isChecked && !isCount(value, most) ? { error: words.sizeError(most) } : {})}>
      <Input
        ref={ref}
        type="number"
        min={1}
        max={most}
        value={value}
        onValueChange={onValueChange}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          leave(event)
          if (event.key !== 'Enter') return
          event.preventDefault()
          submit.current?.click()
        }}
      />
    </Field>
  )
  return (
    <div role="group" aria-label={words.size} className="blocks-table-size">
      {field(words.rows, rows, MOST_ROWS, setRows, first)}
      {field(words.columns, columns, MOST_COLUMNS, setColumns)}
      <Button ref={submit} tone="accent" onClick={add}>{words.addTable}</Button>
    </div>
  )
}

export const tableSize = (words: TableBlockTexts) => Extension.create({
  name: 'tableSize',

  addProseMirrorPlugins() {
    const { editor } = this
    const forms = new WeakMap<Node, ReactRenderer>()
    const formAt = (position: number) => Decoration.widget(position, (_, getPos) => {
      const props: SizeFormProps = {
        words,
        editor,
        position() {
          const inside = getPos()
          return inside === undefined ? undefined : inside - 1
        },
      }
      const form = new ReactRenderer(SizeForm, { editor, props })
      forms.set(form.element, form)
      return form.element
    }, { key: 'table-size', ignoreSelection: true, stopEvent: () => true, destroy: (element) => forms.get(element)?.destroy() })
    return [new Plugin({
      props: {
        decorations({ doc }) {
          if (!editor.isEditable) return null
          const shown: Decoration[] = []
          doc.descendants((node, position) => {
            if (node.type.name === nodeName(TABLE) && node.content.size === 0) shown.push(formAt(position + 1))
            return !node.inlineContent
          })
          return DecorationSet.create(doc, shown)
        },
      },
    })]
  },
})
