import { addStyle, type Setting } from './setting.js'
import { cssValue, presetName, valueAt } from './values.js'

const DECLARATIONS = [
  ['fontFamily', 'font-family', ''],
  ['fontSize', 'font-size', 'px'],
  ['fontStyle', 'font-style', ''],
  ['fontWeight', 'font-weight', ''],
  ['letterSpacing', 'letter-spacing', 'px'],
  ['lineHeight', 'line-height', ''],
  ['textColumns', 'column-count', ''],
  ['textDecoration', 'text-decoration', ''],
  ['textIndent', 'text-indent', 'px'],
  ['textShadow', 'text-shadow', ''],
  ['textTransform', 'text-transform', ''],
  ['writingMode', 'writing-mode', ''],
] as const

/** `fontFamily` and `fontSize` name a preset. Everything else is in `style.typography`. */
export const typography: Setting = {
  write(values, dress) {
    const family = presetName(values.fontFamily)
    const size = presetName(values.fontSize)
    if (family) dress.classes.push(`has-${family}-font-family`)
    if (size) dress.classes.push(`has-${size}-font-size`)
    if (values.fitText === true) dress.classes.push('has-fit-text')
    for (const [name, declaration, unit] of DECLARATIONS) {
      addStyle(dress, declaration, cssValue(valueAt(values, 'style', 'typography', name), unit))
    }
  },
}
