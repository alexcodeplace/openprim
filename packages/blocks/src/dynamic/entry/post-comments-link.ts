import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** A link to the comments of the post. */
export const postCommentsLink: BlockType = markerBlock({
  name: 'core/post-comments-link',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
