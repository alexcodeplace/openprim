import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What somebody wrote about a term. */
export const termDescription: BlockType = markerBlock({
  name: 'core/term-description',
  order: [],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
})
