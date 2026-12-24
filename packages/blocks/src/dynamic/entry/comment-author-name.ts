import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentAuthorName: BlockType = markerBlock({
  name: 'core/comment-author-name',
  defaults: { isLink: true, linkTarget: '_self' },
  order: ['isLink', 'linkTarget'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comment-template'],
})
