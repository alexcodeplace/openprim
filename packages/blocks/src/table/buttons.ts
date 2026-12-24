import { childPlaces, closeTag, onlyElement, openTag, readClasses, readMarkup, toParts, type HtmlElement } from '../html/index.js'
import { markerValues, readSupports, valueAt } from '../supports/index.js'
import { dress, hasOnlyChildren, olderSettings } from '../text/settings.js'
import type { Attributes, Block, BlockType, Json } from '../types.js'

/** With a size for its letters, it has one more class. */
export const customFontSize = (values: Attributes): string | undefined => (
  values.fontSize || valueAt(values, 'style', 'typography', 'fontSize') ? 'has-custom-font-size' : undefined
)

const boxOf = (block: Block): HtmlElement | null => {
  const box = onlyElement(readMarkup(block.parts))
  return box?.name === 'div' ? box : null
}

const SIDES: readonly unknown[] = ['left', 'center', 'right']

/** Where the buttons stand, when it is said as in older versions. `undefined` when it is not. */
function olderLayout({ align, contentJustification, orientation }: Attributes): Attributes | undefined {
  const side = contentJustification ?? (SIDES.includes(align) ? align : undefined)
  if (side === undefined && orientation === undefined) return undefined
  return { type: 'flex', ...(side !== undefined && { justifyContent: side }), ...(orientation !== undefined && { orientation }) }
}

export const buttons: BlockType = {
  name: 'core/buttons',
  group: 'table',
  defaults: { layout: { type: 'flex' } },
  // All of them are shared ones, but here the color of the text comes last.
  order: ['lock', 'metadata', 'align', 'className', 'style', 'backgroundColor', 'gradient', 'fontSize', 'fontFamily', 'borderColor', 'layout', 'shadow', 'anchor', 'textColor'],
  fields: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['wide', 'full'],
  children: ['core/button'],
  read(block) {
    const box = olderLayout(block.attributes) ? null : boxOf(block)
    return box && { values: readSupports(this.supports, block.attributes, box), fields: {}, children: block.children }
  },
  readOlder(block) {
    const box = boxOf(block)
    if (!box || !hasOnlyChildren(box.nodes)) return null
    const { attributes } = block
    const { align, contentJustification, orientation } = attributes
    const layout = olderLayout(attributes)
    const named = (start: string, value: Json | undefined) => (typeof value === 'string' ? [`${start}${value}`] : [])
    const known = [...named('align', align), ...named('is-content-justification-', contentJustification), ...named('is-', orientation), 'has-custom-font-size']
    const older = layout ? readClasses(box.attributes.class).filter((name) => known.includes(name)) : []
    const today = layout ? {
      ...markerValues(attributes, ['contentJustification', 'orientation', ...(SIDES.includes(align) ? ['align'] : [])]),
      layout: { ...layout, ...(attributes.layout as Attributes | undefined) },
    } : attributes
    const values = olderSettings(this, today, box, { class: ['wp-block-buttons', ...older].join(' ') })
    return values && { values, fields: {}, children: block.children }
  },
  write({ values, children }) {
    const own = { class: ['wp-block-buttons', customFontSize(values)].filter(Boolean).join(' ') }
    return { attributes: values, parts: toParts(openTag('div', dress(this, values, own)), childPlaces(children.length), closeTag('div')) }
  },
}
