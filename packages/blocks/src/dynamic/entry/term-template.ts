import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What stands in it is shown for each term of the loop. */
export const termTemplate: BlockType = markerBlock({
  name: 'core/term-template',
  order: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
  children: 'any',
  ancestors: ['core/terms-query'],
})
