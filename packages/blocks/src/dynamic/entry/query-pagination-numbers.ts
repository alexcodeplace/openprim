import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

export const queryPaginationNumbers: BlockType = markerBlock({
  name: 'core/query-pagination-numbers',
  defaults: { midSize: 2 },
  order: ['midSize'],
  supports: ['anchor', 'className', 'color', 'typography'],
  parents: ['core/query-pagination'],
})
