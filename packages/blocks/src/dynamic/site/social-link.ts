import { markerType } from './marker.js'

export const socialLink = markerType({
  name: 'core/social-link',
  defaults: {},
  order: ['url', 'service', 'label', 'rel'],
  addresses: ['url'],
  supports: ['anchor', 'className'],
  parents: ['core/social-links'],
})
