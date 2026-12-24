import type { Attributes } from '../types.js'
import type { Setting } from './setting.js'

/** `anchor`: the `id` of the element. Older texts do not have it in the marker. */
export const anchor: Setting = {
  read: ({ attributes }): Attributes => (attributes.id === undefined ? {} : { anchor: attributes.id }),
  write(values, dress) {
    if (typeof values.anchor === 'string') dress.id = values.anchor
  },
}
