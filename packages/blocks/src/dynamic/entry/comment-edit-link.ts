import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** A link that only people see who may change the comment. */
export const commentEditLink: BlockType = markerBlock({
  name: 'core/comment-edit-link',
  defaults: { linkTarget: '_self' },
  order: ['linkTarget'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comment-template'],
})
