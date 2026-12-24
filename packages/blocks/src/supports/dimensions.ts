import { addStyle, type Setting } from './setting.js'
import { cssValue, valueAt } from './values.js'

const DECLARATIONS = [
  ['height', 'height'],
  ['minHeight', 'min-height'],
  ['minWidth', 'min-width'],
  ['width', 'width'],
] as const

/** `style.dimensions`. The aspect ratio in it stands only in the marker. */
export const dimensions: Setting = {
  write(values, dress) {
    for (const [name, declaration] of DECLARATIONS) {
      addStyle(dress, declaration, cssValue(valueAt(values, 'style', 'dimensions', name)))
    }
  },
}
