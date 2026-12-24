import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const commentsPaginationPrevious: BlockType = markerBlock({
  name: 'core/comments-pagination-previous',
  texts: { label: 'words' },
  order: ['label'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  parents: ['core/comments-pagination'],
})
