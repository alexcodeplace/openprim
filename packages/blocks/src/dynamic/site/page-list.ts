import { markerType } from './marker.js'

/** The pages of the site, or those below one page. */
export const pageList = markerType({
  name: 'core/page-list',
  defaults: { parentPageID: 0 },
  order: ['parentPageID'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  children: ['core/page-list-item'],
})
