import type { BlockType } from '../../types.js'
import { loopBlock } from './loop-block.js'

/** The comments of the post. With `legacy` the server draws all of them, and nothing is in the block. */
export const comments: BlockType = loopBlock({
  name: 'core/comments',
  className: 'wp-block-comments',
  defaults: { tagName: 'div', legacy: false },
  order: ['tagName', 'legacy'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  alignments: ['wide', 'full'],
  staysBare: ({ legacy }) => legacy === true,
})
