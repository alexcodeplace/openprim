import type { Attributes } from '@openprim/blocks'
import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { nodeName } from '../document/names'

const PARAGRAPH = nodeName('core/paragraph')
const LIST = nodeName('core/list')

/** What the page shows for settings that only these blocks have. The styles are in `styles.css`. */
function looksOf(type: string, values: Attributes): Record<string, string> | null {
  if (type === PARAGRAPH) return values.dropCap === true ? { 'data-drop-cap': '' } : null
  if (type !== LIST || values.ordered !== true) return null
  const { start, reversed, type: numbers } = values
  return {
    ...(typeof start === 'number' && { start: String(start) }),
    ...(reversed === true && { reversed: '' }),
    ...(typeof numbers === 'string' && { 'data-numbers': numbers }),
  }
}

export const looks = Extension.create({
  name: 'textLooks',
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      decorations({ doc }) {
        const shown: Decoration[] = []
        doc.descendants((node, position) => {
          const attributes = node.attrs.values ? looksOf(node.type.name, node.attrs.values as Attributes) : null
          if (attributes && Object.keys(attributes).length > 0) shown.push(Decoration.node(position, position + node.nodeSize, attributes))
          return !node.inlineContent
        })
        return DecorationSet.create(doc, shown)
      },
    },
  })],
})
