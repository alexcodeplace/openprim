import { markerType } from './marker.js'

/** Links to the posts of a month, a year and so on. */
export const archives = markerType({
  name: 'core/archives',
  defaults: { displayAsDropdown: false, showLabel: true, showPostCounts: false, type: 'monthly' },
  order: ['displayAsDropdown', 'showLabel', 'showPostCounts', 'type'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'dimensions'],
  sizes: ['minHeight'],
})
