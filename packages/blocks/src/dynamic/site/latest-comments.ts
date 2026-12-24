import { markerType } from './marker.js'

export const latestComments = markerType({
  name: 'core/latest-comments',
  defaults: { commentsToShow: 5, displayAvatar: true, displayDate: true, displayContent: 'excerpt' },
  order: ['commentsToShow', 'displayAvatar', 'displayDate', 'displayContent'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
