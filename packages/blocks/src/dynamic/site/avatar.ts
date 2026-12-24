import { markerType } from './marker.js'

/** The picture of a user, or of who wrote the post. */
export const avatar = markerType({
  name: 'core/avatar',
  defaults: { size: 96, isLink: false, linkTarget: '_self' },
  order: ['userId', 'size', 'isLink', 'linkTarget'],
  supports: ['align', 'anchor', 'className', 'spacing', 'border', 'shadow'],
  alignments: ['left', 'center', 'right'],
})
