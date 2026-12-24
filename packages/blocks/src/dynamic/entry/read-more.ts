import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** A link to the post. */
export const readMore: BlockType = markerBlock({
  name: 'core/read-more',
  defaults: { linkTarget: '_self' },
  texts: { content: 'html' },
  order: ['content', 'linkTarget'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
