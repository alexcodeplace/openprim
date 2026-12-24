import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentReplyLink: BlockType = markerBlock({
  name: 'core/comment-reply-link',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comment-template'],
})
