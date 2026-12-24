import { presetName } from './values.js'
import type { Setting } from './setting.js'

/** `align`: left, center, right, wide or full. Its class stands right behind the name of the block, before every other one. */
export const align: Setting = {
  write(values, dress) {
    const side = presetName(values.align)
    if (side) dress.classes.splice(dress.classes[0]?.startsWith('wp-block-') ? 1 : 0, 0, `align${side}`)
  },
}
