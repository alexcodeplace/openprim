import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The whole post, for a template or a loop. In the text of the post itself it would hold itself. */
export const postContent: BlockType = markerBlock({
  name: 'core/post-content',
  defaults: { tagName: 'div' },
  order: ['tagName'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
})
