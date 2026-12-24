import { element, onlyElement, readClasses, readMarkup } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import type { Attributes, BlockType } from '../types.js'
import { linesOf } from './lines.js'
import { dress, olderSettings, shadowClass, withShownShadow } from './settings.js'

const own = (values: Attributes) => ({
  class: [values.dropCap === true && 'has-drop-cap', shadowClass(values)].filter(Boolean).join(' ') || undefined,
  dir: typeof values.direction === 'string' ? values.direction : undefined,
})

export const paragraph: BlockType = {
  name: 'core/paragraph',
  group: 'text',
  defaults: { dropCap: false },
  fields: ['content'],
  order: ['dropCap', 'placeholder', 'direction'],
  supports: ['align', 'textAlign', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
  read(block) {
    const line = onlyElement(readMarkup(block.parts))
    if (line?.name !== 'p' || line.inner === null) return null
    const { align } = block.attributes
    // It was the alignment of the text.
    if (typeof align === 'string' && readClasses(line.attributes.class).includes(`has-text-align-${align}`)) return null
    return { values: readSupports(this.supports, block.attributes, line), fields: { content: line.inner }, children: [] }
  },
  readOlder(block) {
    const nodes = readMarkup(block.parts)
    if (!nodes || block.children.length > 0) return null
    const line = onlyElement(nodes)
    if (line?.name === 'p' && line.inner !== null) {
      const hasDropCap = readClasses(line.attributes.class).includes('has-drop-cap')
      // Only one of the two may say the direction. What the reader of the page sees comes first.
      const { direction } = block.attributes
      const { dir } = line.attributes
      const said: Attributes = {
        ...markerValues(withShownShadow(block.attributes, line), hasDropCap ? ['direction'] : ['direction', 'dropCap']),
        ...((dir === 'ltr' || dir === 'rtl') && { direction: dir }),
      }
      const values = olderSettings(this, said, line, own(said))
      if (values) return { values: { ...(direction !== undefined && { direction }), ...values }, fields: { content: line.inner }, children: [] }
    }
    const lines = linesOf(nodes, true)
    return lines && { values: block.attributes, fields: { content: lines.join('<br>') }, children: [] }
  },
  write({ values, fields }) {
    return { attributes: values, parts: [element('p', dress(this, values, own(values)), fields.content)] }
  },
}
