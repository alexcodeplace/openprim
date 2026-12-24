import { childPlaces, closeTag, onlyElement, openTag, readMarkup, toParts, type HtmlElement, type TagAttributes } from '../html/index.js'
import { readSupports, valueAt } from '../supports/index.js'
import { dress, hasOnlyChildren, olderSettings } from '../text/settings.js'
import type { Attributes, Block, BlockType } from '../types.js'

interface Older {
  readonly attributes: Attributes
  /** The element with the settings of the block, and with nothing but the children in it. */
  readonly element: HtmlElement
}

interface Box extends Pick<BlockType, 'name' | 'defaults' | 'order' | 'supports' | 'children' | 'parents' | 'alignments' | 'sizes'> {
  readonly tag?: (values: Attributes) => string
  /** What the element has besides the shared settings. */
  readonly own: (values: Attributes) => TagAttributes
  /** Says in the way of today what an older version said in another one. */
  readonly older?: (found: Older) => Older
}

/** Older versions said `inherit` for what is a type of its own today. */
function isOlderLayout(attributes: Attributes): boolean {
  return valueAt(attributes, 'layout', 'inherit') === true && valueAt(attributes, 'layout', 'type') === undefined
}

const withLayoutType = (attributes: Attributes): Attributes => (
  isOlderLayout(attributes) ? { ...attributes, layout: { ...(attributes.layout as Attributes), type: 'constrained' } } : attributes
)

/** A block that is one element with other blocks in it. */
export function box({ tag = () => 'div', own, older = (found) => found, ...type }: Box): BlockType {
  const elementOf = (block: Block) => onlyElement(readMarkup(block.parts))
  return {
    ...type,
    group: 'layout',
    fields: [],
    read(block) {
      const element = elementOf(block)
      if (!element || isOlderLayout(block.attributes)) return null
      return { values: readSupports(type.supports, block.attributes, element), fields: {}, children: block.children }
    },
    readOlder(block) {
      const found = elementOf(block)
      if (!found) return null
      const { attributes, element } = older({ attributes: withLayoutType(block.attributes), element: found })
      if (element.name !== tag(attributes) || !hasOnlyChildren(element.nodes)) return null
      const values = olderSettings(type, attributes, element, own(attributes))
      return values && { values, fields: {}, children: block.children }
    },
    write({ values, children }) {
      const name = tag(values)
      return { attributes: values, parts: toParts(openTag(name, dress(type, values, own(values))), childPlaces(children.length), closeTag(name)) }
    },
  }
}
