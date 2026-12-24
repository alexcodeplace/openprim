import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The name of a term. Level `0` is a paragraph. */
export const termName: BlockType = markerBlock({
  name: 'core/term-name',
  defaults: { level: 0, isLink: false },
  order: ['level', 'isLink', 'levelOptions'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
})
