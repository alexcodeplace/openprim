import type { Attributes } from '../../types.js'
import { markerType } from './marker.js'

/** Older versions have one category, as a text. */
const older = (attributes: Attributes): Attributes | null => (
  typeof attributes.categories === 'string' && /^\d+$/.test(attributes.categories) ? { ...attributes, categories: [{ id: Number(attributes.categories) }] } : null
)

export const latestPosts = markerType({
  name: 'core/latest-posts',
  defaults: {
    postsToShow: 5,
    displayPostContent: false,
    displayPostContentRadio: 'excerpt',
    excerptLength: 55,
    displayAuthor: false,
    displayPostDate: false,
    order: 'desc',
    orderBy: 'date',
    displayFeaturedImage: false,
    featuredImageSizeSlug: 'thumbnail',
    featuredImageSizeWidth: null,
    featuredImageSizeHeight: null,
    addLinkToFeaturedImage: false,
  },
  order: [
    'categories', 'selectedAuthor', 'postsToShow', 'displayPostContent', 'displayPostContentRadio', 'excerptLength', 'displayAuthor',
    'displayPostDate', 'order', 'orderBy', 'displayFeaturedImage', 'featuredImageAlign', 'featuredImageSizeSlug', 'featuredImageSizeWidth',
    'featuredImageSizeHeight', 'addLinkToFeaturedImage',
  ],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  older,
})
