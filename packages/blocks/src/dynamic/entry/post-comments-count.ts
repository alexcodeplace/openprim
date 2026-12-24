import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** How many comments the post has. */
export const postCommentsCount: BlockType = markerBlock({
  name: 'core/post-comments-count',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
