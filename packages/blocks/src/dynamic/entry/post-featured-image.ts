import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** The picture of the post. Its sizes are attributes of its own, and not in `style.dimensions`. */
export const postFeaturedImage: BlockType = markerBlock({
  name: 'core/post-featured-image',
  defaults: { isLink: false, scale: 'cover', rel: '', linkTarget: '_self', dimRatio: 0, useFirstImageFromPost: false },
  order: [
    'isLink', 'aspectRatio', 'width', 'height', 'scale', 'sizeSlug', 'rel', 'linkTarget', 'overlayColor', 'customOverlayColor', 'dimRatio',
    'gradient', 'customGradient', 'useFirstImageFromPost',
  ],
  supports: ['align', 'anchor', 'className', 'spacing', 'border', 'shadow'],
})
