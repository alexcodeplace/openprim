import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What a loop shows when nothing is found. */
export const queryNoResults: BlockType = markerBlock({
  name: 'core/query-no-results',
  order: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  children: 'any',
  ancestors: ['core/query'],
})
