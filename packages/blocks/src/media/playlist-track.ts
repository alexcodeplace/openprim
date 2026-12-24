import type { BlockType } from '../types.js'
import { areMediaAddresses, isPictureAddress } from './shared.js'

/** Only the marker says what it is. */
export const playlistTrack: BlockType = {
  name: 'core/playlist-track',
  group: 'media',
  defaults: { type: 'audio' },
  order: ['id', 'src', 'type', 'album', 'artist', 'image', 'imageAlt', 'length', 'title'],
  fields: [],
  supports: ['className'],
  parents: ['core/playlist'],
  dynamic: true,
  read({ attributes, parts }) {
    const isKnown = parts.join('').trim() === '' && areMediaAddresses(attributes.src) && isPictureAddress(attributes.image)
    return isKnown ? { values: attributes, fields: {}, children: [] } : null
  },
  write: ({ values }) => ({ attributes: values, parts: [] }),
}
