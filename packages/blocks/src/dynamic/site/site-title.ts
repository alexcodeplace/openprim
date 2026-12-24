import { markerType } from './marker.js'

export const siteTitle = markerType({
  name: 'core/site-title',
  defaults: { level: 1, levelOptions: [0, 1, 2, 3, 4, 5, 6], isLink: true, linkTarget: '_self' },
  order: ['level', 'levelOptions', 'isLink', 'linkTarget'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
})
