import { readClasses, readStyle, writeStyle, type HtmlElement, type TagAttributes } from '../html/index.js'
import type { Attributes, Support } from '../types.js'
import { align } from './align.js'
import { anchor } from './anchor.js'
import { ariaLabel } from './aria-label.js'
import { border } from './border.js'
import { className } from './class-name.js'
import { color } from './color.js'
import { dimensions } from './dimensions.js'
import { layout } from './layout.js'
import type { Dress, Setting } from './setting.js'
import { shadow } from './shadow.js'
import { spacing } from './spacing.js'
import { textAlign } from './text-align.js'
import { typography } from './typography.js'

export { gradientName } from './color.js'
export { cssValue, pick, presetName, valueAt } from './values.js'

/** In the order in which their classes and declarations are written. */
const SETTINGS: { readonly [name in Support]: Setting } = {
  textAlign, align, anchor, ariaLabel, className, border, color, dimensions, spacing, typography, shadow, layout,
}

const ORDER = Object.keys(SETTINGS) as Support[]

/** The values of a block: what its marker says, and what `element` says of these settings. */
export function readSupports(supports: readonly Support[], attributes: Attributes, element: HtmlElement): Attributes {
  let values = attributes
  for (const name of supports) values = { ...values, ...SETTINGS[name].read?.(element) }
  return values
}

/**
 * The attributes of one element that shows these settings. `own` is what the element has besides them. A block that
 * shows some settings on another element than its outer one calls this for each, with the settings that belong there.
 */
export function writeSupports(supports: readonly Support[], values: Attributes, own: TagAttributes = {}): TagAttributes {
  const dress: Dress = {
    classes: typeof own.class === 'string' ? readClasses(own.class) : [],
    styles: typeof own.style === 'string' ? readStyle(own.style) : [],
  }
  for (const name of ORDER) if (supports.includes(name)) SETTINGS[name].write?.(values, dress)
  return {
    ...own,
    id: dress.id ?? own.id,
    'aria-label': dress.label ?? own['aria-label'],
    class: dress.classes.length > 0 ? [...new Set(dress.classes)].join(' ') : undefined,
    style: writeStyle(dress.styles),
  }
}

/** What goes into the marker: the values without `names`, which only the markup says. */
export function markerValues(values: Attributes, names: readonly string[]): Attributes {
  return Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)))
}
