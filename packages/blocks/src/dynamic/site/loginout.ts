import { markerType } from './marker.js'

/** A link to log in, or to log out. */
export const loginout = markerType({
  name: 'core/loginout',
  defaults: { displayLoginAsForm: false, redirectToCurrent: true },
  order: ['displayLoginAsForm', 'redirectToCurrent'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
