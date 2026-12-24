import { decodeAttribute } from '../html/escape.js'
import { element, onlyElement, readMarkup, type HtmlElement, type HtmlNode } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import type { Attributes, Block, BlockType } from '../types.js'
import { dress, olderSettings } from './settings.js'

const own = { class: 'wp-block-math' }
const ONLY_IN_MARKUP = ['latex', 'mathML']
const TEX = 'application/x-tex'

/** What only says how a formula is drawn. */
const LOOKS: ReadonlySet<string> = new Set(['class', 'data-latex', 'display', 'style', 'xmlns'])

const textOf = (nodes: readonly HtmlNode[]): string => (
  nodes.map((node) => (node.kind === 'element' ? textOf(node.nodes) : node.kind === 'text' ? decodeAttribute(node.source) : '')).join('')
)

function find(nodes: readonly HtmlNode[], isIt: (element: HtmlElement) => boolean): HtmlElement | null {
  for (const node of nodes) {
    if (node.kind !== 'element') continue
    const found = isIt(node) ? node : find(node.nodes, isIt)
    if (found) return found
  }
  return null
}

/** The formula as somebody typed it stands in the drawing of it. */
function formulaOf(math: HtmlElement): Attributes {
  const typed = find(math.nodes, ({ name, attributes }) => name === 'annotation' && attributes.encoding === TEX)
  return { mathML: math.inner ?? '', ...(typed && { latex: textOf(typed.nodes) }) }
}

/** The LaTeX as WordPress keeps it, for a formula that only the marker explains. */
function explained(latex: string, drawing?: HtmlElement): string {
  const only = drawing && onlyElement(drawing.nodes)
  const drawn = only ? only.outer ?? '' : drawing?.inner ? element('mrow', {}, drawing.inner) : ''
  const text = latex.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return element('semantics', {}, drawn + element('annotation', { encoding: TEX }, text))
}

const boxOf = (block: Block): HtmlElement | null => onlyElement(readMarkup(block.parts))

export const math: BlockType = {
  name: 'core/math',
  group: 'text',
  defaults: {},
  fields: [],
  order: [],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  read(block) {
    if (block.parts.join('').trim() === '') return { values: block.attributes, fields: {}, children: [] }
    const box = boxOf(block)
    const drawing = box && onlyElement(box.nodes)
    if (drawing?.name !== 'math') return null
    return { values: { ...readSupports(this.supports, block.attributes, box!), ...formulaOf(drawing) }, fields: {}, children: [] }
  },
  readOlder(block) {
    const { latex } = block.attributes
    const isText = typeof latex === 'string' && latex !== ''
    if (block.parts.join('').trim() === '') return isText ? { values: { ...block.attributes, mathML: explained(latex) }, fields: {}, children: [] } : null
    const box = boxOf(block)
    const drawing = box?.name === 'math' ? box : box && onlyElement(box.nodes)
    if (!box || drawing?.name !== 'math' || !Object.keys(drawing.attributes).every((name) => LOOKS.has(name))) return null
    const values = drawing === box ? block.attributes : olderSettings(this, block.attributes, box, own)
    const formula = formulaOf(drawing)
    return values && { values: { ...values, ...formula, ...(isText && !('latex' in formula) && { mathML: explained(latex, drawing) }) }, fields: {}, children: [] }
  },
  write({ values }) {
    const { mathML } = values
    return {
      attributes: markerValues(values, ONLY_IN_MARKUP),
      parts: typeof mathML === 'string' && mathML !== '' ? [element('div', dress(this, values, own), element('math', { display: 'block' }, mathML))] : [],
    }
  },
}
