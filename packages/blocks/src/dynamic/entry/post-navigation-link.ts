import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** A link to the post before or after this one. */
export const postNavigationLink: BlockType = markerBlock({
  name: 'core/post-navigation-link',
  defaults: { type: 'next', showTitle: false, linkLabel: false, arrow: 'none', taxonomy: '' },
  texts: { label: 'html' },
  order: ['type', 'label', 'showTitle', 'linkLabel', 'arrow', 'taxonomy'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
