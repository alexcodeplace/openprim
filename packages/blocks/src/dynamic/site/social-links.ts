import { childPlaces, closeTag, onlyElement, openTag, readMarkup, toParts, type TagAttributes } from '../../html/index.js'
import { readSupports } from '../../supports/index.js'
import { dress, hasOnlyChildren, olderSettings } from '../../text/settings.js'
import type { Attributes, Block, BlockType } from '../../types.js'

const listOf = ({ parts }: Block) => {
  const list = onlyElement(readMarkup(parts))
  return list?.name === 'ul' && hasOnlyChildren(list.nodes) ? list : null
}

const own = ({ size, showLabels, iconColorValue, iconBackgroundColorValue }: Attributes): TagAttributes => ({
  class: [
    'wp-block-social-links',
    ...(typeof size === 'string' && size ? [size] : []),
    ...(showLabels === true ? ['has-visible-labels'] : []),
    ...(iconColorValue ? ['has-icon-color'] : []),
    ...(iconBackgroundColorValue ? ['has-icon-background-color'] : []),
  ].join(' '),
})

/** A row of links to profiles. The app draws each of them. */
export const socialLinks: BlockType = {
  name: 'core/social-links',
  group: 'dynamic',
  defaults: { openInNewTab: false, showLabels: false, layout: { type: 'flex' } },
  fields: [],
  order: [
    'iconColor', 'customIconColor', 'iconColorValue', 'iconBackgroundColor', 'customIconBackgroundColor', 'iconBackgroundColorValue',
    'openInNewTab', 'showLabels', 'size',
  ],
  supports: ['align', 'anchor', 'className', 'color', 'spacing', 'border', 'shadow', 'layout'],
  alignments: ['left', 'center', 'right'],
  children: ['core/social-link'],
  read(block) {
    const list = listOf(block)
    return list && { values: readSupports(this.supports, block.attributes, list), fields: {}, children: block.children }
  },
  readOlder(block) {
    const list = listOf(block)
    const values = list && olderSettings(this, block.attributes, list, own(block.attributes))
    return values && { values, fields: {}, children: block.children }
  },
  write({ values, children }) {
    return { attributes: values, parts: toParts(openTag('ul', dress(this, values, own(values))), childPlaces(children.length), closeTag('ul')) }
  },
}
