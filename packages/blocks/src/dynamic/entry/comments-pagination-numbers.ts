import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentsPaginationNumbers: BlockType = markerBlock({
  name: 'core/comments-pagination-numbers',
  order: [],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing'],
  parents: ['core/comments-pagination'],
})
