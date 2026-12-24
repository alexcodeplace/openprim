import { markerType } from './marker.js'

/** A month with links to the days that have posts. */
export const calendar = markerType({
  name: 'core/calendar',
  defaults: {},
  order: ['month', 'year'],
  supports: ['align', 'anchor', 'className', 'color', 'typography'],
})
