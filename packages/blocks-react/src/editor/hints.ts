import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { fieldNodeName, isChildren, isField } from '../document/names'
import { BlockSelection, chosenBlocks, isAcross } from '../editing/block-selection'
import { shownSupports } from '../supports/shown'
import { addAtEnd } from './actions'
import type { Shell } from './shell'
import { isHidden } from './titles'

/** What is only shown: words in empty fields, a button in empty blocks, the shared settings of blocks with nodes of their own, and which blocks are selected. */
export const hints = (shell: () => Shell) => Extension.create({
  name: 'blockHints',

  addProseMirrorPlugins() {
    const { editor } = this
    const addHere = (getPos: () => number | undefined) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'blocks-add-here'
      button.textContent = shell().words.addHere
      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', () => {
        const position = getPos()
        if (position === undefined) return
        addAtEnd(editor, shell(), position - 1)
        editor.view.focus()
      })
      return button
    }
    return [new Plugin({
      props: {
        decorations({ doc, selection }) {
          const { texts, words, readOnly } = shell()
          const shown: Decoration[] = []
          doc.descendants((node, position, parent) => {
            const own = texts.of(node)
            if (own?.node) {
              const { className, styles } = shownSupports(own.type, texts.valuesOf(node))
              const style = Object.entries(styles).map(([name, value]) => `${name}: ${value}`).join('; ')
              shown.push(Decoration.node(position, position + node.nodeSize, { 'data-block': own.type.name, class: className, style }))
            }
            // Somebody who edits the text still sees it.
            if (own && isHidden(node, texts)) shown.push(Decoration.node(position, position + node.nodeSize, { 'data-hidden-block': words.hidden }))
            if (isField(node)) {
              if (node.content.size > 0 || !parent || readOnly) return false
              const known = texts.of(parent)
              const name = known?.type.fields.find((one) => fieldNodeName(known.type.name, one) === node.type.name)
              const field = name === undefined ? undefined : known?.fields?.[name]
              const isHere = selection.$from.parent === node && selection.empty
              const hint = known === texts.writing ? (isHere || doc.childCount === 1 ? words.write : '') : field?.placeholder ?? field?.title ?? ''
              if (hint) shown.push(Decoration.node(position, position + node.nodeSize, { 'data-hint': hint }))
              return false
            }
            if (isChildren(node) && node.childCount === 0 && !readOnly) {
              shown.push(Decoration.widget(position + 1, (_, getPos) => addHere(getPos), { key: 'add-here', ignoreSelection: true, stopEvent: () => true }))
            }
            return !node.inlineContent
          })
          if (selection instanceof BlockSelection || isAcross(selection)) {
            const { start, nodes } = chosenBlocks(selection)
            let position = start
            for (const node of nodes) {
              shown.push(Decoration.node(position, position + node.nodeSize, { class: 'blocks-selected' }))
              position += node.nodeSize
            }
          }
          return DecorationSet.create(doc, shown)
        },
      },
    })]
  },
})
