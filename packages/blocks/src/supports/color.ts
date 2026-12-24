import { readClasses } from '../html/index.js'
import type { Json } from '../types.js'
import { addStyle, type Setting } from './setting.js'
import { cssValue, presetName, valueAt } from './values.js'

/** The only preset that keeps its name in the class as it is. */
export const gradientName = (value: Json | undefined): string => (typeof value === 'string' ? readClasses(value).join('-') : '')

/** `textColor`, `backgroundColor` and `gradient` name a preset. Own colors are in `style.color`, those of links in `style.elements.link`. */
export const color: Setting = {
  write(values, dress) {
    const textPreset = presetName(values.textColor)
    const backgroundPreset = presetName(values.backgroundColor)
    const gradientPreset = gradientName(values.gradient)
    const text = cssValue(valueAt(values, 'style', 'color', 'text'))
    const background = cssValue(valueAt(values, 'style', 'color', 'background'))
    const gradient = cssValue(valueAt(values, 'style', 'color', 'gradient'))

    if (textPreset) dress.classes.push(`has-${textPreset}-color`)
    if (backgroundPreset) dress.classes.push(`has-${backgroundPreset}-background-color`)
    if (gradientPreset) dress.classes.push(`has-${gradientPreset}-gradient-background`)
    if (textPreset || text) dress.classes.push('has-text-color')
    if (backgroundPreset || gradientPreset || background || gradient) dress.classes.push('has-background')
    if (valueAt(values, 'style', 'elements', 'link', 'color')) dress.classes.push('has-link-color')

    addStyle(dress, 'color', text)
    addStyle(dress, 'background-color', background)
    addStyle(dress, 'background', gradient)
  },
}
