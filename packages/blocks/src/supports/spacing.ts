import { addStyle, type Setting } from './setting.js'
import { cssValue, valueAt } from './values.js'

/**
 * `style.spacing.margin` and `padding`, for all sides at once or for each. The space between children, `blockGap`, stands
 * only in the marker.
 */
export const spacing: Setting = {
  write(values, dress) {
    for (const name of ['margin', 'padding']) {
      addStyle(dress, name, cssValue(valueAt(values, 'style', 'spacing', name)))
      for (const side of ['top', 'right', 'bottom', 'left']) {
        addStyle(dress, `${name}-${side}`, cssValue(valueAt(values, 'style', 'spacing', name, side)))
      }
    }
  },
}
