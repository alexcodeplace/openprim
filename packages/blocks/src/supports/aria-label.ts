import type { Setting } from './setting.js'

/** `ariaLabel`: what a screen reader calls the block. */
export const ariaLabel: Setting = {
  write(values, dress) {
    if (typeof values.ariaLabel === 'string') dress.label = values.ariaLabel
  },
}
