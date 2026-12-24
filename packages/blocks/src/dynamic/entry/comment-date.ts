import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentDate: BlockType = markerBlock({
  name: 'core/comment-date',
  defaults: { isLink: true },
  order: ['format', 'isLink'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comment-template'],
})
