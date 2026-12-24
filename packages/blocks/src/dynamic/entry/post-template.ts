import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What stands in it is shown for each post of the loop. */
export const postTemplate: BlockType = markerBlock({
  name: 'core/post-template',
  order: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
  children: 'any',
  ancestors: ['core/query'],
})
