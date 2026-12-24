import { markerType } from './marker.js'

export const siteTagline = markerType({
  name: 'core/site-tagline',
  defaults: { level: 0, levelOptions: [0, 1, 2, 3, 4, 5, 6] },
  order: ['level', 'levelOptions'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
})
