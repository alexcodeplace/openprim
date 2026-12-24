import { markerType } from './marker.js'

/** The latest entries of a feed. */
export const rss = markerType({
  name: 'core/rss',
  defaults: {
    columns: 2, blockLayout: 'list', feedURL: '', itemsToShow: 5, displayExcerpt: false, displayAuthor: false, displayDate: false, excerptLength: 55, openInNewTab: false,
  },
  order: [
    'columns', 'blockLayout', 'feedURL', 'itemsToShow', 'displayExcerpt', 'displayAuthor', 'displayDate', 'excerptLength', 'openInNewTab',
    'rel',
  ],
  addresses: ['feedURL'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
