import { element, onlyElement, readMarkup, writeStyle } from '../html/index.js'
import { cssValue, readSupports } from '../supports/index.js'
import { dress, olderSettings } from '../text/settings.js'
import type { Attributes, BlockType } from '../types.js'

const own = (values: Attributes) => ({
  style: writeStyle((['height', 'width'] as const).flatMap((name): [string, string][] => {
    const size = cssValue(values[name])
    return size === undefined ? [] : [[name, size]]
  })),
  'aria-hidden': 'true',
  class: 'wp-block-spacer',
})

export const spacer: BlockType = {
  name: 'core/spacer',
  group: 'layout',
  defaults: { height: '100px' },
  order: ['height', 'width'],
  fields: [],
  supports: ['anchor', 'className', 'spacing'],
  read(block) {
    const gap = onlyElement(readMarkup(block.parts))
    return gap && { values: readSupports(this.supports, block.attributes, gap), fields: {}, children: [] }
  },
  readOlder(block) {
    const gap = onlyElement(readMarkup(block.parts))
    if (gap?.name !== 'div' || gap.nodes.length > 0) return null
    const values = olderSettings(this, block.attributes, gap, own({ ...this.defaults, ...block.attributes }))
    return values && { values, fields: {}, children: [] }
  },
  write({ values }) {
    return { attributes: values, parts: [element('div', dress(this, values, own(values)))] }
  },
}
