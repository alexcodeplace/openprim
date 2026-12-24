import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** Picture, name and text of the author in one block, from older versions. `textAlign` is an attribute of its own here. */
export const postAuthor: BlockType = markerBlock({
  name: 'core/post-author',
  defaults: { avatarSize: 48, showAvatar: true, isLink: false, linkTarget: '_self' },
  order: ['textAlign', 'avatarSize', 'showAvatar', 'showBio', 'byline', 'isLink', 'linkTarget'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border'],
})
