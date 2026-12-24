import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The title of the post. */
export const postTitle: BlockType = markerBlock({
  name: 'core/post-title',
  defaults: { level: 2, isLink: false, rel: '', linkTarget: '_self' },
  order: ['level', 'levelOptions', 'isLink', 'rel', 'linkTarget', 'placeholder'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
})
