import { Extension } from '@tiptap/core'
import type { Attributes } from '@openprim/blocks'
import { TextSelection } from '@tiptap/pm/state'
import { markNameOf } from '../document/formats'
import { nodeName } from '../document/names'
import { change } from '../editing/history'
import { textAt } from '../parts'

/** Delete at the end of a paragraph brings the address of the embed below into it, as a link. */
export const embedKeys = Extension.create({
  name: 'embedKeys',
  // Before the keys that all blocks have.
  priority: 200,

  addKeyboardShortcuts() {
    const { editor } = this
    const join = (): boolean => {
      const { selection, schema } = editor.state
      const { $from, empty } = selection
      if (!(selection instanceof TextSelection) || !empty || $from.depth < 2 || $from.node(-1).type.name !== nodeName('core/paragraph')) return false
      if ($from.parent.content.size === 0 || $from.parentOffset < $from.parent.content.size) return false
      const next = $from.node(-2).maybeChild($from.index(-2) + 1)
      // A caption would get lost.
      if (next?.type.name !== nodeName('core/embed') || next.textContent) return false
      const url = textAt(next.attrs.values as Attributes, 'url')
      if (!url) return false
      const start = $from.after(-1)
      change(editor, (tr) => {
        tr.delete(start, start + next.nodeSize)
        tr.insert($from.pos, schema.text(url, [schema.marks[markNameOf('a')!]!.create({ tag: 'a', attributes: { href: url } })]))
        tr.setSelection(TextSelection.create(tr.doc, $from.pos))
      })
      return true
    }
    return { Delete: join, 'Mod-Delete': join }
  },
})
