import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The links to the other pages of a loop. */
export const queryPagination: BlockType = markerBlock({
  name: 'core/query-pagination',
  defaults: { paginationArrow: 'none', showLabel: true, layout: { type: 'flex' } },
  order: ['paginationArrow', 'showLabel'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'layout'],
  children: ['core/query-pagination-previous', 'core/query-pagination-numbers', 'core/query-pagination-next'],
  ancestors: ['core/query'],
})
