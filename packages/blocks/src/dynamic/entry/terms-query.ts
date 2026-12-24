import type { BlockType } from '../../types.js'
import { loopBlock } from './loop-block.js'

/** A loop over terms. `termQuery` says which ones, and is always written as a whole. */
export const termsQuery: BlockType = loopBlock({
  name: 'core/terms-query',
  className: 'wp-block-terms-query',
  defaults: {
    termQuery: { perPage: 10, taxonomy: 'category', order: 'asc', orderBy: 'name', include: [], hideEmpty: true, showNested: false, inherit: false },
    tagName: 'div',
  },
  order: ['termQuery', 'tagName'],
  supports: ['align', 'anchor', 'className', 'spacing', 'layout'],
  alignments: ['wide', 'full'],
})
