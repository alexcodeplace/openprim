import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** What the author says about themself. */
export const postAuthorBiography: BlockType = markerBlock({
  name: 'core/post-author-biography',
  order: [],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
