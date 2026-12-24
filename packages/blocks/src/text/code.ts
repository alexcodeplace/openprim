import { element, onlyElement, readMarkup, type HtmlElement } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import type { Block, BlockType } from '../types.js'
import { dress, olderSettings } from './settings.js'

const own = { class: 'wp-block-code' }

function codeOf(block: Block): { readonly box: HtmlElement; readonly content: string } | null {
  const box = onlyElement(readMarkup(block.parts))
  const [code, ...others] = box?.name === 'pre' ? box.nodes : []
  // A `pre` shows every space, so nothing at all may stand next to the code.
  if (!box || others.length > 0 || code?.kind !== 'element' || code.name !== 'code' || code.inner === null) return null
  return Object.keys(code.attributes).length === 0 ? { box, content: code.inner } : null
}

export const code: BlockType = {
  name: 'core/code',
  group: 'text',
  defaults: {},
  fields: ['content'],
  order: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide'],
  read(block) {
    const found = codeOf(block)
    return found && { values: readSupports(this.supports, block.attributes, found.box), fields: { content: found.content }, children: [] }
  },
  readOlder(block) {
    const found = codeOf(block)
    const values = found && olderSettings(this, block.attributes, found.box, own)
    return values && { values, fields: { content: found.content }, children: [] }
  },
  write({ values, fields }) {
    return { attributes: values, parts: [element('pre', dress(this, values, own), element('code', {}, fields.content))] }
  },
}
