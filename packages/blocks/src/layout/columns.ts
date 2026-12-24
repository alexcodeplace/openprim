import { readStyle } from '../html/index.js'
import { cssValue, presetName } from '../supports/index.js'
import { box } from './box.js'

const classes = (...names: readonly (string | false | undefined)[]): string => names.filter(Boolean).join(' ')

export const columns = box({
  name: 'core/columns',
  defaults: { isStackedOnMobile: true },
  order: ['verticalAlignment', 'isStackedOnMobile', 'templateLock'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
  children: ['core/column'],
  own({ verticalAlignment, isStackedOnMobile }) {
    const side = presetName(verticalAlignment)
    return { class: classes('wp-block-columns', side && `are-vertically-aligned-${side}`, isStackedOnMobile === false && 'is-not-stacked-on-mobile') }
  },
})

export const column = box({
  name: 'core/column',
  defaults: {},
  order: ['verticalAlignment', 'width', 'templateLock'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  children: 'any',
  parents: ['core/columns'],
  own({ verticalAlignment, width }) {
    const side = presetName(verticalAlignment)
    const basis = cssValue(width, '')
    return { class: classes('wp-block-column', side && `is-vertically-aligned-${side}`), style: basis && `flex-basis:${basis}` }
  },
  /** A width in the marker without its unit. The element has both. */
  older({ attributes, element }) {
    const basis = readStyle(element.attributes.style ?? '').find(([name]) => name === 'flex-basis')?.[1]
    return { attributes: typeof attributes.width === 'number' && basis ? { ...attributes, width: basis } : attributes, element }
  },
})
