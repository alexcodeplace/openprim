import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The form to write a comment. */
export const postCommentsForm: BlockType = markerBlock({
  name: 'core/post-comments-form',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'dimensions'],
})
