import { childPlaces, closeTag, onlyElement, openTag, readMarkup, tokenize, toParts, type HtmlElement } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import type { Block, BlockContent, BlockType } from '../types.js'
import { linesOf } from './lines.js'
import { olderList } from './list.js'
import { dress, hasOnlyChildren, isGap, olderSettings } from './settings.js'

type Inside = Pick<BlockContent, 'fields' | 'children'>

/** An item in which a list has no block of its own, or a line stands in a `p`. `null` when it is not one of these. */
function olderInside({ nodes }: HtmlElement): Inside | null {
  if (!nodes.some((node) => node.kind === 'element' && ['ul', 'ol', 'p', 'div'].includes(node.name))) return null
  const lists = nodes.findIndex((node) => node.kind === 'element' && (node.name === 'ul' || node.name === 'ol'))
  const end = lists < 0 ? nodes.length : lists
  const lines = linesOf(nodes.slice(0, end))
  const children = nodes.slice(end).filter((node) => !isGap(node)).map((node) => (node.kind === 'element' ? olderList(node) : null))
  return lines && children.every((child) => child !== null) ? { fields: { content: lines.join('<br>') }, children } : null
}

/** `read` and `readOlder` both ask, and so does every list in the item. Without this, each level would double the work. */
const olderInsides = new WeakMap<Block, Inside | null>()

function olderInsideOf(block: Block, item: HtmlElement): Inside | null {
  let older = olderInsides.get(block)
  if (older === undefined) {
    older = olderInside(item)
    olderInsides.set(block, older)
  }
  return older
}

/** The text is what stands before the first child. */
function inside(block: Block, item: HtmlElement): Inside {
  let content = item.inner
  if (content === null) {
    const tokens = tokenize(block.parts[0] ?? '')
    content = tokens.slice(tokens.findIndex(({ kind }) => kind === 'open') + 1).map(({ source }) => source).join('')
  }
  return { fields: { content }, children: block.children }
}

const itemOf = (block: Block): HtmlElement | null => {
  const item = onlyElement(readMarkup(block.parts))
  return item?.name === 'li' ? item : null
}

export const listItem: BlockType = {
  name: 'core/list-item',
  group: 'text',
  defaults: {},
  fields: ['content'],
  order: ['placeholder'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow'],
  children: ['core/list'],
  parents: ['core/list'],
  read(block) {
    const item = itemOf(block)
    if (!item || olderInsideOf(block, item)) return null
    return { values: readSupports(this.supports, block.attributes, item), ...inside(block, item) }
  },
  readOlder(block) {
    const item = itemOf(block)
    const values = item && olderSettings(this, block.attributes, item)
    if (!values) return null
    const older = olderInsideOf(block, item)
    if (older) return { values, ...older }
    const firstChild = item.nodes.findIndex(({ kind }) => kind === 'place')
    return firstChild < 0 || hasOnlyChildren(item.nodes.slice(firstChild)) ? { values, ...inside(block, item) } : null
  },
  write({ values, fields, children }) {
    return { attributes: values, parts: toParts(openTag('li', dress(this, values)), fields.content ?? '', childPlaces(children.length), closeTag('li')) }
  },
}
