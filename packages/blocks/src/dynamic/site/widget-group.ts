import { childPlaces, element, onlyElements, readClasses, readMarkup, toParts } from '../../html/index.js'
import { markerValues } from '../../supports/index.js'
import { hasOnlyChildren } from '../../text/settings.js'
import type { BlockType } from '../../types.js'

/** A title with widgets below it. */
export const widgetGroup: BlockType = {
  name: 'core/widget-group',
  group: 'dynamic',
  defaults: {},
  fields: ['title'],
  order: ['title'],
  // Its markup has no outer element that could show more. A class stands only in the marker, too.
  supports: ['className'],
  children: 'any',
  read({ attributes, parts, children }) {
    const nodes = readMarkup(parts)
    const [title, box, ...others] = (nodes && onlyElements(nodes)) ?? []
    if (title?.name !== 'h2' || title.inner === null || box?.name !== 'div' || others.length > 0) return null
    if (!readClasses(box.attributes.class).includes('wp-widget-group__inner-blocks') || !hasOnlyChildren(box.nodes)) return null
    return { values: markerValues(attributes, title.inner ? ['title'] : []), fields: { title: title.inner }, children }
  },
  write({ values, fields: { title = '' }, children }) {
    return {
      attributes: title ? { ...values, title } : values,
      parts: toParts(
        element('h2', { class: 'widget-title' }, title),
        '<div class="wp-widget-group__inner-blocks">', childPlaces(children.length), '</div>',
      ),
    }
  },
}
