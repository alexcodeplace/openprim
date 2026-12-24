import { markerType } from './marker.js'

/** Terms, larger the more posts they have. */
export const tagCloud = markerType({
  name: 'core/tag-cloud',
  defaults: { numberOfTags: 45, taxonomy: 'post_tag', showTagCounts: false, smallestFontSize: '8pt', largestFontSize: '22pt' },
  order: ['numberOfTags', 'taxonomy', 'showTagCounts', 'smallestFontSize', 'largestFontSize'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow'],
})
