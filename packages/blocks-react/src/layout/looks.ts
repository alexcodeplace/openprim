import type { Attributes, Json } from '@openprim/blocks'
import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { COLUMN, COLUMNS, HEADING, inside, objectAt, valuesIn } from './nodes'
import { kindOf } from './make'

type Shown = Record<string, string>

/** One size, and nothing that could start another declaration. */
const sizeOf = (value: Json | undefined): string => (typeof value === 'string' && /^[\w.%+\-*/(), ]+$/.test(value) ? value : '')
const wordOf = (value: Json | undefined): string => (typeof value === 'string' ? value : '')

/** What the page shows for settings that only these blocks have. The styles are in `styles.css`. */
function looksOf(type: string, values: Attributes): Shown {
  if (type === COLUMNS) {
    return { ...(wordOf(values.verticalAlignment) && { 'data-place': wordOf(values.verticalAlignment) }), ...(values.isStackedOnMobile === false && { 'data-beside': '' }) }
  }
  if (type === COLUMN) {
    const width = sizeOf(values.width)
    return { ...(wordOf(values.verticalAlignment) && { 'data-place': wordOf(values.verticalAlignment) }), ...(width && { style: `flex: 0 1 ${width}` }) }
  }
  if (type === HEADING && values.showIcon !== false) return { 'data-sign': values.iconPosition === 'left' ? 'left' : 'right' }
  return {}
}

/** What a block in a row or a grid says about its place there. */
function placeOf(around: Attributes, values: Attributes): string {
  const { selfStretch, flexSize, columnSpan, rowSpan } = objectAt(objectAt(values, 'style'), 'layout')
  const spans = (name: string, span: Json | undefined) => (typeof span === 'number' && span > 1 ? [`${name}: span ${span}`] : [])
  if (kindOf(around) === 'grid') return [...spans('grid-column', columnSpan), ...spans('grid-row', rowSpan)].join('; ')
  if (objectAt(around, 'layout').type !== 'flex') return ''
  if (selfStretch === 'fill') return 'flex-grow: 1'
  const size = sizeOf(flexSize)
  if (!size || (selfStretch !== 'fixed' && selfStretch !== 'fixedNoShrink')) return ''
  return `flex-basis: ${size}${selfStretch === 'fixedNoShrink' ? '; flex-shrink: 0' : ''}`
}

export const looks = Extension.create({
  name: 'layoutLooks',
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      decorations({ doc }) {
        const shown: Decoration[] = []
        doc.descendants((node, start) => {
          const own = looksOf(node.type.name, valuesIn(node))
          if (Object.keys(own).length > 0) shown.push(Decoration.node(start, start + node.nodeSize, own))
          if (valuesIn(node).layout) {
            for (const child of inside({ node, start })) {
              const style = placeOf(valuesIn(node), valuesIn(child.node))
              if (style) shown.push(Decoration.node(child.start, child.start + child.node.nodeSize, { style }))
            }
          }
          return !node.inlineContent
        })
        return DecorationSet.create(doc, shown)
      },
    },
  })],
})
