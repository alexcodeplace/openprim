import { childPlaces, closeTag, onlyElement, openTag, readMarkup, toParts, type HtmlElement, type TagAttributes } from '../html/index.js'
import { cssValue, readSupports } from '../supports/index.js'
import type { Attributes, Block, BlockType } from '../types.js'
import { listItem } from './list-item.js'
import { blockFor, dress, hasOnlyChildren, isGap, olderSettings } from './settings.js'

/** Only a numbered list shows a style, a first number and the other direction. */
function own({ ordered, type, start, reversed }: Attributes): TagAttributes {
  const isNumbered = ordered === true
  const shape = cssValue(type)
  return {
    reversed: isNumbered && reversed === true,
    start: isNumbered && typeof start === 'number' ? start : undefined,
    style: isNumbered && shape && shape !== 'decimal' ? `list-style-type:${shape}` : undefined,
    class: 'wp-block-list',
  }
}

const tagOf = (values: Attributes): string => (values.ordered === true ? 'ol' : 'ul')

/** The items of a list in which they have no blocks of their own. */
function olderItems({ nodes }: HtmlElement): Block[] | null {
  const items: Block[] = []
  for (const node of nodes) {
    if (isGap(node)) continue
    const item = node.kind === 'element' && node.name === 'li' ? blockFor(listItem, node) : null
    if (!item) return null
    items.push(item)
  }
  return items
}

/** The block for a list in an item or a quote, when only the markup has it. */
export function olderList(element: HtmlElement): Block | null {
  const { name, attributes } = element
  if (name === 'ul') return blockFor(list, element)
  if (name !== 'ol') return null
  const type = /^list-style-type:\s*([\w-]+)\s*;?$/.exec(attributes.style?.trim() ?? '')?.[1]
  const start = Number.parseInt(attributes.start ?? '', 10)
  return blockFor(list, element, {
    ordered: true,
    ...(type && { type }),
    ...(!Number.isNaN(start) && { start }),
    ...(attributes.reversed !== undefined && { reversed: true }),
  })
}

const listOf = (block: Block): HtmlElement | null => {
  const element = onlyElement(readMarkup(block.parts))
  return element?.name === tagOf(block.attributes) ? element : null
}

export const list: BlockType = {
  name: 'core/list',
  group: 'text',
  defaults: { ordered: false },
  fields: [],
  order: ['ordered', 'type', 'start', 'reversed', 'placeholder'],
  supports: ['align', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
  children: ['core/list-item'],
  read(block) {
    const element = listOf(block)
    return element && { values: readSupports(this.supports, block.attributes, element), fields: {}, children: block.children }
  },
  readOlder(block) {
    const element = listOf(block)
    const values = element && olderSettings(this, block.attributes, element, own(block.attributes))
    if (!values) return null
    const children = hasOnlyChildren(element.nodes) ? block.children : olderItems(element)
    return children && { values, fields: {}, children }
  },
  write({ values, children }) {
    const tag = tagOf(values)
    return { attributes: values, parts: toParts(openTag(tag, dress(this, values, own(values))), childPlaces(children.length), closeTag(tag)) }
  },
}
