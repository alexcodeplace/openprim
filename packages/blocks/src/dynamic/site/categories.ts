import { markerType } from './marker.js'

/** The terms of a taxonomy, such as categories or tags. */
export const categories = markerType({
  name: 'core/categories',
  defaults: {
    taxonomy: 'category', displayAsDropdown: false, showHierarchy: false, showPostCounts: false, showOnlyTopLevel: false, showEmpty: false, showLabel: true,
  },
  order: ['taxonomy', 'displayAsDropdown', 'showHierarchy', 'showPostCounts', 'showOnlyTopLevel', 'showEmpty', 'label', 'showLabel'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow'],
})
