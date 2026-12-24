import { markerType } from './marker.js'

export const homeLink = markerType({
  name: 'core/home-link',
  defaults: { opensInNewTab: false },
  fields: ['label'],
  order: ['label', 'opensInNewTab', 'description'],
  supports: ['anchor', 'className', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  parents: ['core/navigation'],
})
