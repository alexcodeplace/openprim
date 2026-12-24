import { markerType } from './marker.js'

/** Blocks that come with the theme, by their `slug`. */
export const pattern = markerType({
  name: 'core/pattern',
  defaults: {},
  order: ['slug'],
  supports: ['className'],
})
