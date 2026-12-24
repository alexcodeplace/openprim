import { element, onlyElement, onlyElements, readMarkup, type HtmlElement } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import { dress } from '../text/settings.js'
import type { Attributes, BlockType } from '../types.js'

/** The word "undefined" is what WordPress itself writes there. */
const own = ({ width, columns }: Attributes) => ({ class: `wp-block-text-columns align${typeof width === 'string' ? width : 'undefined'} columns-${typeof columns === 'object' ? '' : String(columns)}` })

function textOf(column: HtmlElement): string | null {
  const text = onlyElement(column.nodes)
  return text?.name === 'p' ? text.inner : null
}

/** From before there were `columns`. `content` has the text of each one as HTML, and only the markup says it. */
export const textColumns: BlockType = {
  name: 'core/text-columns',
  group: 'layout',
  defaults: { columns: 2 },
  order: ['columns', 'width'],
  fields: [],
  supports: ['className'],
  read(block) {
    const outer = onlyElement(readMarkup(block.parts))
    const content = outer && onlyElements(outer.nodes)?.map(textOf)
    if (!outer || !content?.every((text) => text !== null)) return null
    return { values: { ...readSupports(this.supports, block.attributes, outer), content }, fields: {}, children: [] }
  },
  write({ values }) {
    const content = Array.isArray(values.content) ? values.content : []
    const columns = content.map((text) => element('div', { class: 'wp-block-column' }, element('p', {}, String(text))))
    return {
      attributes: markerValues(values, ['content']),
      parts: [element('div', dress(this, values, own(values)), columns.join(''))],
    }
  },
}
