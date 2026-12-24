import { markerType } from './marker.js'

/** One page in a list of pages. The app makes them, but a text can have one, and then also alone. */
export const pageListItem = markerType({
  name: 'core/page-list-item',
  defaults: {},
  order: ['id', 'label', 'title', 'link', 'hasChildren'],
  addresses: ['link'],
  supports: ['anchor', 'className'],
})
