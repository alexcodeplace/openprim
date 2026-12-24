import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What stands in it is shown for each comment. */
export const commentTemplate: BlockType = markerBlock({
  name: 'core/comment-template',
  order: [],
  supports: ['align', 'anchor', 'className', 'typography', 'spacing', 'border'],
  children: 'any',
  parents: ['core/comments'],
})
