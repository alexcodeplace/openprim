import { presetName, valueAt } from './values.js'
import type { Setting } from './setting.js'

/** `style.typography.textAlign`. Older texts say `textAlign`. */
export const textAlign: Setting = {
  write(values, dress) {
    const side = presetName(valueAt(values, 'style', 'typography', 'textAlign') ?? values.textAlign)
    if (side) dress.classes.push(`has-text-align-${side}`)
  },
}
