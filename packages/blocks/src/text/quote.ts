import { childPlaces, closeTag, element, onlyElement, openTag, readMarkup, toParts, type HtmlElement, type HtmlNode } from '../html/index.js'
import { closeBlock } from '../open.js'
import { readSupports } from '../supports/index.js'
import type { Block, BlockType } from '../types.js'
import { heading } from './heading.js'
import { linesOf } from './lines.js'
import { olderList } from './list.js'
import { paragraph } from './paragraph.js'
import { blockFor, dress, hasOnlyChildren, isGap, olderSettings } from './settings.js'

const own = { class: 'wp-block-quote' }

/** The blocks for the elements of a quote in which they have none. */
function olderChildren(nodes: readonly HtmlNode[]): Block[] | null {
  const children = nodes.map((node) => {
    if (node.kind !== 'element') return null
    if (node.name === 'p') return blockFor(paragraph, node)
    return /^h[1-6]$/.test(node.name) ? blockFor(heading, node, { level: Number(node.name[1]) }) : olderList(node)
  })
  if (children.every((child) => child !== null)) return children
  return linesOf(nodes)?.map((content) => closeBlock(paragraph, { values: {}, fields: { content }, children: [] })) ?? null
}

const quoteOf = (block: Block): HtmlElement | null => {
  const box = onlyElement(readMarkup(block.parts))
  return box?.name === 'blockquote' ? box : null
}

/** What stands in the quote, and the name below it. */
function split({ nodes }: HtmlElement): { readonly body: readonly HtmlNode[]; readonly citation: string } {
  const filled = nodes.filter((node) => !isGap(node))
  const last = filled.at(-1)
  return last?.kind === 'element' && last.name === 'cite' && last.inner !== null
    ? { body: filled.slice(0, -1), citation: last.inner }
    : { body: filled, citation: '' }
}

export const quote: BlockType = {
  name: 'core/quote',
  group: 'text',
  defaults: {},
  fields: ['citation'],
  order: ['textAlign'],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['left', 'right', 'wide', 'full'],
  children: 'any',
  read(block) {
    const box = quoteOf(block)
    return box && { values: readSupports(this.supports, block.attributes, box), fields: { citation: split(box).citation }, children: block.children }
  },
  readOlder(block) {
    const box = quoteOf(block)
    const values = box && olderSettings(this, block.attributes, box, own)
    if (!values) return null
    const { body, citation } = split(box)
    const children = hasOnlyChildren(body) ? block.children : olderChildren(body)
    return children && { values, fields: { citation }, children }
  },
  write({ values, fields: { citation }, children }) {
    return {
      attributes: values,
      parts: toParts(openTag('blockquote', dress(this, values, own)), childPlaces(children.length), citation ? element('cite', {}, citation) : '', closeTag('blockquote')),
    }
  },
}
