import { markerType } from './marker.js'

export const siteLogo = markerType({
  name: 'core/site-logo',
  defaults: { isLink: true, linkTarget: '_self' },
  order: ['width', 'isLink', 'linkTarget', 'shouldSyncIcon'],
  supports: ['align', 'anchor', 'className', 'spacing'],
  alignments: ['left', 'center', 'right'],
})
