import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentsPaginationNext: BlockType = markerBlock({
  name: 'core/comments-pagination-next',
  texts: { label: 'words' },
  order: ['label'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  parents: ['core/comments-pagination'],
})
