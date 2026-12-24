import { readClasses } from '../html/index.js'
import type { Setting } from './setting.js'
import { valueAt } from './values.js'

/** `className`: the classes somebody typed in, and the style of the block. A block with CSS of its own in `style.css` gets a class for it. */
export const className: Setting = {
  write(values, dress) {
    if (typeof values.className === 'string') {
      for (const name of readClasses(values.className)) dress.classes.push(name)
    }
    if (valueAt(values, 'style', 'css')) dress.classes.push('has-custom-css')
  },
}
