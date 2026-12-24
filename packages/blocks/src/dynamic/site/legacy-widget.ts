import { markerType } from './marker.js'

export const legacyWidget = markerType({
  name: 'core/legacy-widget',
  defaults: { id: null, idBase: null, instance: null },
  order: ['id', 'idBase', 'instance'],
  supports: ['className'],
})
