import { addStyle, type Setting } from './setting.js'
import { cssValue, presetName, valueAt } from './values.js'

const CORNERS = [
  ['topLeft', 'border-top-left-radius'],
  ['topRight', 'border-top-right-radius'],
  ['bottomLeft', 'border-bottom-left-radius'],
  ['bottomRight', 'border-bottom-right-radius'],
] as const

const LINE = [['color', ''], ['style', ''], ['width', 'px']] as const

/** `borderColor` names a preset. `style.border` has the line, for all sides at once or for each, and the corners. */
export const border: Setting = {
  write(values, dress) {
    const preset = presetName(values.borderColor)
    if (preset || valueAt(values, 'style', 'border', 'color')) dress.classes.push('has-border-color')
    if (preset) dress.classes.push(`has-${preset}-border-color`)

    for (const [name, unit] of LINE) addStyle(dress, `border-${name}`, cssValue(valueAt(values, 'style', 'border', name), unit))
    addStyle(dress, 'border-radius', cssValue(valueAt(values, 'style', 'border', 'radius')))
    for (const [corner, declaration] of CORNERS) {
      addStyle(dress, declaration, cssValue(valueAt(values, 'style', 'border', 'radius', corner)))
    }
    for (const side of ['top', 'right', 'bottom', 'left']) {
      for (const [name, unit] of LINE) {
        addStyle(dress, `border-${side}-${name}`, cssValue(valueAt(values, 'style', 'border', side, name), unit))
      }
    }
  },
}
