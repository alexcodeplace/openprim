import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The links to the other pages of the comments. */
export const commentsPagination: BlockType = markerBlock({
  name: 'core/comments-pagination',
  defaults: { paginationArrow: 'none', layout: { type: 'flex' } },
  order: ['paginationArrow'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'layout'],
  children: ['core/comments-pagination-previous', 'core/comments-pagination-numbers', 'core/comments-pagination-next'],
  parents: ['core/comments'],
})
