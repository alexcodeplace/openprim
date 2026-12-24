import { markerType } from './marker.js'

/** The way from the home page to this one. */
export const breadcrumbs = markerType({
  name: 'core/breadcrumbs',
  defaults: { prefersTaxonomy: false, separator: '/', showHomeItem: true, showCurrentItem: true, showOnHomePage: false },
  order: ['prefersTaxonomy', 'separator', 'showHomeItem', 'showCurrentItem', 'showOnHomePage'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  alignments: ['wide', 'full'],
})
