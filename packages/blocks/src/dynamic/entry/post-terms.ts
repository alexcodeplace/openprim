import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The categories, the tags or other terms of the post. */
export const postTerms: BlockType = markerBlock({
  name: 'core/post-terms',
  defaults: { separator: ', ', prefix: '', suffix: '' },
  order: ['term', 'separator', 'prefix', 'suffix'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
