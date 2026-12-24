import { addStyle, type Setting } from './setting.js'
import { cssValue, valueAt } from './values.js'

/** `style.shadow` */
export const shadow: Setting = {
  write(values, dress) {
    addStyle(dress, 'box-shadow', cssValue(valueAt(values, 'style', 'shadow'), ''))
  },
}
