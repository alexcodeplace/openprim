import { markerType } from './marker.js'

/** A part of the page around the text, such as its header. */
export const templatePart = markerType({
  name: 'core/template-part',
  defaults: {},
  order: ['slug', 'theme', 'tagName', 'area'],
  supports: ['align', 'className'],
})
