import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** How many posts were found, or which ones are shown. */
export const queryTotal: BlockType = markerBlock({
  name: 'core/query-total',
  defaults: { displayType: 'total-results' },
  order: ['displayType'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
  ancestors: ['core/query'],
})
