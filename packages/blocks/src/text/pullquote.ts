import { element, onlyElement, onlyElements, readMarkup, type HtmlElement } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import type { Block, BlockType } from '../types.js'
import { linesOf } from './lines.js'
import { dress, olderSettings } from './settings.js'

const own = { class: 'wp-block-pullquote' }

function partsOf(block: Block): { readonly figure: HtmlElement; readonly lines: readonly HtmlElement[]; readonly citation: string } | null {
  const figure = onlyElement(readMarkup(block.parts))
  const box = figure?.name === 'figure' ? onlyElement(figure.nodes) : null
  const inside = box?.name === 'blockquote' && Object.keys(box.attributes).length === 0 ? onlyElements(box.nodes) : null
  if (!figure || !inside) return null
  const last = inside.at(-1)
  return last?.name === 'cite' && last.inner !== null
    ? { figure, lines: inside.slice(0, -1), citation: last.inner }
    : { figure, lines: inside, citation: '' }
}

export const pullquote: BlockType = {
  name: 'core/pullquote',
  group: 'text',
  defaults: {},
  fields: ['value', 'citation'],
  order: [],
  supports: ['align', 'textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['left', 'right', 'wide', 'full'],
  read(block) {
    const found = partsOf(block)
    const [line, ...others] = found?.lines ?? []
    if (!found || line?.name !== 'p' || line.inner === null || others.length > 0) return null
    return { values: readSupports(this.supports, block.attributes, found.figure), fields: { value: line.inner, citation: found.citation }, children: [] }
  },
  readOlder(block) {
    const found = partsOf(block)
    const values = found && olderSettings(this, block.attributes, found.figure, own)
    const lines = values && linesOf(found.lines)
    return lines && { values, fields: { value: lines.join('<br>'), citation: found.citation }, children: [] }
  },
  write({ values, fields: { value, citation } }) {
    const inside = element('p', {}, value) + (citation ? element('cite', {}, citation) : '')
    return { attributes: values, parts: [element('figure', dress(this, values, own), element('blockquote', {}, inside))] }
  },
}
