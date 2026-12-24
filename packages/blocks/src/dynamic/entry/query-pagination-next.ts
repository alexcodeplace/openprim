import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const queryPaginationNext: BlockType = markerBlock({
  name: 'core/query-pagination-next',
  texts: { label: 'words' },
  order: ['label'],
  supports: ['anchor', 'className', 'color', 'typography'],
  parents: ['core/query-pagination'],
})
