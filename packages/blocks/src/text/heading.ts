import { element, onlyElement, readMarkup } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import type { Attributes, Block, BlockType } from '../types.js'
import { dress, olderSettings, shadowClass, withShownShadow } from './settings.js'

const own = (values: Attributes) => ({ class: ['wp-block-heading', shadowClass(values)].filter(Boolean).join(' ') })

/** `undefined` for a level that no heading has. */
function tagOf({ level }: Attributes): string | undefined {
  const known = level ?? 2
  return typeof known !== 'object' && /^[1-6]$/.test(String(known)) ? `h${String(known)}` : undefined
}

function titleOf(block: Block) {
  const title = onlyElement(readMarkup(block.parts))
  return title && title.inner !== null && title.name === tagOf(block.attributes) ? { title, content: title.inner } : null
}

export const heading: BlockType = {
  name: 'core/heading',
  group: 'text',
  defaults: { level: 2 },
  fields: ['content'],
  order: ['level', 'levelOptions', 'placeholder'],
  supports: ['align', 'textAlign', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
  read(block) {
    const found = titleOf(block)
    return found && { values: readSupports(this.supports, block.attributes, found.title), fields: { content: found.content }, children: [] }
  },
  readOlder(block) {
    const found = titleOf(block)
    if (!found) return null
    const said = withShownShadow(block.attributes, found.title)
    const values = olderSettings(this, said, found.title, own(said))
    return values && { values, fields: { content: found.content }, children: [] }
  },
  write({ values, fields }) {
    return { attributes: values, parts: [element(tagOf(values) ?? 'h2', dress(this, values, own(values)), fields.content)] }
  },
}
