import { onlyElement, readClasses, readStyle, writeStyle, type HtmlElement } from '../html/index.js'
import { cssValue, valueAt } from '../supports/index.js'
import { boxTag } from '../text/settings.js'
import type { Attributes } from '../types.js'
import { box } from './box.js'

/** Older versions had a second element around the children. */
function withoutInner(element: HtmlElement): HtmlElement {
  const inner = onlyElement(element.nodes)
  return inner && readClasses(inner.attributes.class).includes('wp-block-group__inner-container') ? { ...element, nodes: inner.nodes } : element
}

/** Older versions had the least width only in the marker. */
function withLeastWidth(element: HtmlElement, attributes: Attributes): HtmlElement {
  const width = cssValue(valueAt(attributes, 'style', 'dimensions', 'minWidth'))
  const styles = readStyle(element.attributes.style ?? '')
  if (width === undefined || styles.some(([name]) => name === 'min-width')) return element
  return { ...element, attributes: { ...element.attributes, style: writeStyle([...styles, ['min-width', width]]) ?? '' } }
}

export const group = box({
  name: 'core/group',
  defaults: { tagName: 'div' },
  order: ['tagName', 'templateLock'],
  supports: ['align', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
  children: 'any',
  tag: boxTag,
  own: () => ({ class: 'wp-block-group' }),
  older: ({ attributes, element }) => ({ attributes, element: withLeastWidth(withoutInner(element), attributes) }),
})
