import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The name of the author. */
export const postAuthorName: BlockType = markerBlock({
  name: 'core/post-author-name',
  defaults: { isLink: false, linkTarget: '_self' },
  order: ['isLink', 'linkTarget'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
