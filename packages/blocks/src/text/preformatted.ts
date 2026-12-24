import { element, onlyElement, readMarkup, type HtmlElement } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import type { Block, BlockType } from '../types.js'
import { withBreaks } from './lines.js'
import { dress, olderSettings } from './settings.js'

/** A text in a `pre` that keeps its spaces. The lines end with `<br>`. */
export function linesBlock(name: string, className: string, supports: BlockType['supports']): BlockType {
  const own = { class: className }
  const boxOf = (block: Block): (HtmlElement & { readonly inner: string }) | null => {
    const box = onlyElement(readMarkup(block.parts))
    return box?.name === 'pre' && box.inner !== null ? { ...box, inner: box.inner } : null
  }
  return {
    name,
    group: 'text',
    defaults: {},
    fields: ['content'],
    order: [],
    supports,
    read(block) {
      const box = boxOf(block)
      return box && { values: readSupports(supports, block.attributes, box), fields: { content: box.inner }, children: [] }
    },
    // Some texts have the characters of line breaks. A browser leaves out the first one.
    readOlder(block) {
      const box = boxOf(block)
      const values = box && olderSettings(this, block.attributes, box, own)
      return values && { values, fields: { content: withBreaks(box.inner.replace(/^\r?\n/, '')) }, children: [] }
    },
    write({ values, fields }) {
      return { attributes: values, parts: [element('pre', dress(this, values, own), withBreaks(fields.content ?? ''))] }
    },
  }
}

export const preformatted = linesBlock('core/preformatted', 'wp-block-preformatted', [
  'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions',
])
