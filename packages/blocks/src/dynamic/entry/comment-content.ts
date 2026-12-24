import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentContent: BlockType = markerBlock({
  name: 'core/comment-content',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comment-template'],
})
