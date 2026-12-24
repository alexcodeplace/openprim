import { markerType } from './marker.js'

/** Blocks that the app keeps in one place for many texts, by their number in `ref`. */
export const syncedPattern = markerType({
  name: 'core/block',
  defaults: {},
  order: ['ref', 'content'],
  supports: [],
})
