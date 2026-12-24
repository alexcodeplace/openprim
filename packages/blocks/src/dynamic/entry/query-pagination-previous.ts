import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const queryPaginationPrevious: BlockType = markerBlock({
  name: 'core/query-pagination-previous',
  texts: { label: 'words' },
  order: ['label'],
  supports: ['anchor', 'className', 'color', 'typography'],
  parents: ['core/query-pagination'],
})
