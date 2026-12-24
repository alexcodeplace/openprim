import { closeBlock, openBlock, type Attributes, type Block, type BlockType, type Json } from '@openprim/blocks'
import { button, isButtonAddress } from '@openprim/blocks/table'
import { code, heading, list, listItem, paragraph, preformatted, pullquote, quote, textTypes, verse } from '@openprim/blocks/text'
import { box, INTO_BOXES } from '../editing/boxes'
import type { EditorBlock } from '../types'

/* What the blocks for text can become. */

type Turn = (block: Block) => readonly Block[] | null

/** A new block. */
export const make = (type: BlockType, fields: Readonly<Record<string, string>> = {}, children: readonly Block[] = [], values: Attributes = {}): Block =>
  closeBlock(type, { values, fields, children })

const openText = (block: Block) => {
  const type = textTypes.find(({ name }) => name === block.name)
  return type ? openBlock(type, block) : null
}

/** One text in a block, as inline HTML with `<br>` for its line breaks. */
interface Line {
  readonly html: string
  /** The kind of block that it is in, and the settings that it shows there. */
  readonly name: string | null
  readonly values: Attributes
}

/** The settings that go along to a block of another kind. The first ones are about one block, so only one block can have them. */
const ONCE = ['anchor', 'ariaLabel', 'metadata', 'lock']
const SHARED = [
  'align', 'className', 'style', 'textColor', 'backgroundColor', 'gradient', 'fontSize', 'fontFamily', 'fitText', 'borderColor', 'shadow', 'textShadow',
]
const only = (values: Attributes, names: readonly string[]): Attributes => Object.fromEntries(Object.entries(values).filter(([name]) => names.includes(name)))

const isObject = (value: Json | undefined): value is Attributes => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The settings of a text, and where it has none, those of what is around it. */
const within = (around: Attributes, own: Attributes): Attributes => Object.fromEntries([...new Set([...Object.keys(around), ...Object.keys(own)])].map((name) => {
  const [outer, inner] = [around[name], own[name]]
  return [name, isObject(outer) && isObject(inner) ? within(outer, inner) : inner === undefined ? outer! : inner]
}))

/** A style that has a name belongs to its own kind of block. */
const withoutStyle = (values: Attributes): Attributes => Object.fromEntries(Object.entries(values).flatMap(([name, value]): [string, Json][] => {
  if (name !== 'className' || typeof value !== 'string') return [[name, value]]
  const classes = value.split(/\s+/).filter((one) => one && !one.startsWith('is-style-'))
  return classes.length > 0 ? [[name, classes.join(' ')]] : []
}))

/** The values of a block. Older ones have the alignment of the text under another name. */
function valuesOf(block: Block): Attributes {
  const { textAlign, ...values } = openText(block)?.values ?? {}
  return typeof textAlign === 'string' ? within({ style: { typography: { textAlign } } }, values) : values
}

/** The texts in a block. `null` when there is something else in it. */
function linesOf(block: Block, around: Attributes = {}): readonly Line[] | null {
  const content = openText(block)
  if (!content) return null
  const { fields: { content: text = '', value = '', citation = '' }, children } = content
  const { name } = block
  const own = valuesOf(block)
  const values = within(around, own)
  const others = withoutStyle(only(values, SHARED))
  const inside = children.map((child) => linesOf(child, others))
  if (inside.some((lines) => lines === null)) return null
  const below = inside.flatMap((lines) => lines ?? [])
  const said = citation ? [{ html: citation, name: null, values: others }] : []
  const first = (lines: readonly Line[]) => lines.map((line, index) => (index === 0 ? { ...line, values: within(only(own, ONCE), line.values) } : line))
  switch (name) {
    case 'core/paragraph':
    case 'core/heading':
    case 'core/preformatted':
    case 'core/verse':
      return [{ html: text, name, values }]
    case 'core/code':
      return [{ html: text.replace(/\r\n?|\n/g, '<br>'), name, values }]
    case 'core/pullquote':
      return [{ html: value, name, values }, ...said]
    case 'core/list':
      return first(below)
    case 'core/list-item':
      return [{ html: text, name, values }, ...below]
    case 'core/quote':
      return first([...below, ...said])
    default:
      return null
  }
}

const FITTING: ReadonlySet<string> = new Set(['core/paragraph', 'core/heading', 'core/verse'])

/** The settings that a new block of this kind has, too. */
export function sharedValues({ name, values }: Pick<Line, 'name' | 'values'>, type: BlockType): Attributes {
  if (name === type.name) return values
  return withoutStyle(Object.fromEntries(Object.entries(only(values, [...ONCE, ...SHARED])).filter(([key, value]) => {
    if (key === 'align') return type.alignments?.some((side) => side === value) ?? false
    if (key === 'ariaLabel') return type.supports.includes(key)
    return key !== 'fitText' || FITTING.has(type.name)
  })))
}

/** For several texts in one new block. They can only have the settings of the block that they were in. */
const valuesOfAll = (block: Block, lines: readonly Line[], type: BlockType): Attributes => (
  sharedValues(lines.length === 1 ? lines[0]! : { name: block.name, values: valuesOf(block) }, type)
)

/** One new block for every text. */
const each = (type: BlockType): Turn => (block) => {
  const lines = linesOf(block)
  if (lines?.length === 0) return [make(type, { content: '' })]
  return lines && lines.map((line) => make(type, { content: line.html }, [], sharedValues(line, type)))
}

/** All texts in one new block, below each other. */
const all = (type: BlockType, field: string, lineBreak = '<br>'): Turn => (block) => {
  const lines = linesOf(block)
  return lines && [make(type, { [field]: lines.map(({ html }) => html).join('<br>').replaceAll('<br>', lineBreak) }, [], valuesOfAll(block, lines, type))]
}

function toQuote(block: Block): readonly Block[] | null {
  if (block.name !== 'core/pullquote') return [make(quote, {}, [block])]
  const content = openText(block)
  const { value = '', citation = '' } = content?.fields ?? {}
  return content && [make(quote, { citation }, [make(paragraph, { content: value })], sharedValues({ name: block.name, values: valuesOf(block) }, quote))]
}

function toPullquote(block: Block): readonly Block[] | null {
  const content = openText(block)
  const lines = linesOf(block)
  if (!content || !lines) return null
  const citation = content.fields.citation ?? ''
  const said = citation ? lines.slice(0, -1) : lines
  return [make(pullquote, { value: said.map(({ html }) => html).join('<br>'), citation }, [], valuesOfAll(block, said, pullquote))]
}

function toHtml(block: Block): readonly Block[] | null {
  const content = openText(block)
  if (!content) return null
  // Never part of the page, so nothing in it loads or runs.
  const template = document.createElement('template')
  template.innerHTML = content.fields.content ?? ''
  return [{ name: 'core/html', attributes: {}, parts: [`\n${template.content.textContent ?? ''}\n`], children: [] }]
}

/** A button is a link, so there is none in its words. The only one in the text gives its address. `null` when no button may lead there. */
function toButton(line: Line): Block | null {
  // Never part of the page, so nothing in it loads or runs.
  const template = document.createElement('template')
  template.innerHTML = line.html
  const links = template.content.querySelectorAll('a')
  const url = links.length === 1 ? links[0]!.getAttribute('href') : null
  if (url && !isButtonAddress(url)) return null
  links.forEach((link) => link.replaceWith(...link.childNodes))
  return make(button, { text: links.length > 0 ? template.innerHTML : line.html }, [], { ...sharedValues(line, button), ...(url && { url }) })
}

const TURNS = {
  'core/paragraph': each(paragraph),
  'core/heading': each(heading),
  'core/list': (block) => {
    const lines = linesOf(block)
    return lines && [make(list, {}, lines.map((line) => make(listItem, { content: line.html }, [], sharedValues(line, listItem))))]
  },
  'core/quote': toQuote,
  'core/pullquote': toPullquote,
  'core/code': all(code, 'content', '\n'),
  'core/preformatted': all(preformatted, 'content'),
  'core/verse': all(verse, 'content'),
  ...INTO_BOXES,
  'core/buttons': (block) => {
    const made = linesOf(block)?.map(toButton)
    const buttons = made?.filter((one) => one !== null)
    return buttons && buttons.length === made?.length ? buttons.map((one) => box('core/buttons', {}, '<div class="wp-block-buttons">', '</div>', [one])) : null
  },
  'core/html': toHtml,
} satisfies Readonly<Record<string, Turn>>

/** What an item of a list can become. A list in it stays one: in the item, or below the paragraph. */
export const itemTurns = {
  'core/paragraph': (block, count = 1) => {
    const content = openText(block)
    // WordPress offers it for one item only.
    if (!content || count > 1) return null
    return [make(paragraph, { content: content.fields.content ?? '' }, [], sharedValues({ name: block.name, values: valuesOf(block) }, paragraph)), ...content.children]
  },
  ...INTO_BOXES,
  // And this one for several.
  'core/quote': (block, count = 1) => (count > 1 ? [make(quote, {}, [block])] : null),
} satisfies NonNullable<EditorBlock['turnsInto']>

/** What one kind of block can become, by the short names of the others. */
export const turnsInto = (...names: readonly string[]): NonNullable<EditorBlock['turnsInto']> => (
  Object.fromEntries(Object.entries<Turn>(TURNS).filter(([name]) => names.includes(name.replace('core/', ''))))
)
