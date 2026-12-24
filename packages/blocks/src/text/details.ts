import { childPlaces, closeTag, element, onlyElement, openTag, readMarkup, toParts, type HtmlElement } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import type { Attributes, Block, BlockContent, BlockType } from '../types.js'
import { dress, hasOnlyChildren, isGap, olderSettings } from './settings.js'

const own = (values: Attributes) => ({
  class: 'wp-block-details',
  name: typeof values.name === 'string' && values.name !== '' ? values.name : undefined,
  open: values.showContent === true,
})

/** Only the markup says `name`: of the blocks with the same one, only one is open at a time. */
function partsOf(block: Block): { readonly box: HtmlElement; readonly attributes: Attributes; readonly inside: Pick<BlockContent, 'fields' | 'children'> } | null {
  const box = onlyElement(readMarkup(block.parts))
  const [summary, ...others] = box?.name === 'details' ? box.nodes.filter((node) => !isGap(node)) : []
  if (!box || summary?.kind !== 'element' || summary.name !== 'summary' || summary.inner === null) return null
  if (Object.keys(summary.attributes).length > 0 || !hasOnlyChildren(others)) return null
  const { name } = box.attributes
  return {
    box,
    attributes: name ? { ...block.attributes, name } : markerValues(block.attributes, ['name']),
    inside: { fields: { summary: summary.inner }, children: block.children },
  }
}

export const details: BlockType = {
  name: 'core/details',
  group: 'text',
  defaults: { showContent: false },
  fields: ['summary'],
  order: ['showContent', 'placeholder'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  sizes: ['minWidth'],
  alignments: ['wide', 'full'],
  children: 'any',
  read(block) {
    const found = partsOf(block)
    return found && { values: readSupports(this.supports, found.attributes, found.box), ...found.inside }
  },
  readOlder(block) {
    const found = partsOf(block)
    const values = found && olderSettings(this, found.attributes, found.box, own(found.attributes))
    return values && { values, ...found.inside }
  },
  write({ values, fields, children }) {
    return {
      attributes: markerValues(values, ['name']),
      parts: toParts(openTag('details', dress(this, values, own(values))), element('summary', {}, fields.summary), childPlaces(children.length), closeTag('details')),
    }
  },
}
