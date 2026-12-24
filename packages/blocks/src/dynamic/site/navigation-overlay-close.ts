import { markerType } from './marker.js'

/** The button that closes a menu on a small screen. */
export const navigationOverlayClose = markerType({
  name: 'core/navigation-overlay-close',
  defaults: { displayMode: 'icon' },
  order: ['displayMode', 'text'],
  supports: ['className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
