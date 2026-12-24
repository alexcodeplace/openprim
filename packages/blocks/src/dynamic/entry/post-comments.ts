import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The old name of the comments. Only the server of WordPress knows it. */
export const postComments: BlockType = markerBlock({
  name: 'core/post-comments',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
