import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The beginning of the post, or the summary that somebody wrote for it. */
export const postExcerpt: BlockType = markerBlock({
  name: 'core/post-excerpt',
  defaults: { showMoreOnNewLine: true, excerptLength: 55 },
  order: ['moreText', 'showMoreOnNewLine', 'excerptLength'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
