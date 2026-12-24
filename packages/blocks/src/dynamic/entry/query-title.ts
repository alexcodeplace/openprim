import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The title of an archive or of the results of a search. */
export const queryTitle: BlockType = markerBlock({
  name: 'core/query-title',
  defaults: { level: 1, showPrefix: true, showSearchTerm: true },
  order: ['type', 'level', 'levelOptions', 'showPrefix', 'showSearchTerm'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  alignments: ['wide', 'full'],
})
