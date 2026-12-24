import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** How many posts a term has. */
export const termCount: BlockType = markerBlock({
  name: 'core/term-count',
  defaults: { bracketType: 'round' },
  order: ['bracketType'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
