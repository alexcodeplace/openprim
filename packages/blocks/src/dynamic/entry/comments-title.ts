import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The heading above the comments. */
export const commentsTitle: BlockType = markerBlock({
  name: 'core/comments-title',
  defaults: { showPostTitle: true, showCommentsCount: true, level: 2 },
  order: ['showPostTitle', 'showCommentsCount', 'level', 'levelOptions'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  ancestors: ['core/comments'],
})
