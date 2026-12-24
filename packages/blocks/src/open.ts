import { changeBlock } from './change.js'
import { changeMarkup, readClasses, sameMarkup, tokenize, toParts } from './html/index.js'
import { inOrderOf, sameJson } from './json.js'
import { isUnreadable } from './marker.js'
import type { Attributes, Block, BlockContent, BlockType, Json } from './types.js'

/** Without the values everybody knows. One that `old` wrote down all the same stays. */
function withoutDefaults(attributes: Attributes, defaults: Attributes, old: Attributes = {}): Attributes {
  return Object.fromEntries(Object.entries(attributes).filter(([name, value]) => (
    !Object.hasOwn(defaults, name) || !sameJson(value, defaults[name]) || (Object.hasOwn(old, name) && sameJson(value, old[name]))
  )))
}

/** WordPress writes the attributes that many blocks share behind the ones of the block, in this order. */
const SHARED = [
  'lock', 'metadata', 'align', 'className', 'style', 'backgroundColor', 'textColor', 'gradient', 'fontSize', 'fontFamily', 'textShadow',
  'borderColor', 'layout', 'shadow', 'ariaLabel', 'anchor', 'fitText',
]

/** What each of these colors belongs to. One that the type does not offer stands behind all the others. */
const COLORS = { backgroundColor: 'background', textColor: 'text', gradient: 'gradient' } as const

function inTypeOrder({ order, colors }: BlockType, attributes: Attributes): Attributes {
  if (!order) return attributes
  const others = Object.entries(COLORS).filter(([, part]) => colors?.includes(part) === false).map(([name]) => name)
  const names = [...order, ...SHARED.filter((name) => !others.includes(name)), ...others]
  return inOrderOf(attributes, Object.fromEntries(names.map((name) => [name, null])))
}

/** The markers stand on lines of their own. */
function withLines(parts: readonly (string | null)[]): (string | null)[] {
  const joined = toParts(parts)
  if (joined.length === 0) return joined
  return toParts(joined[0]?.startsWith('\n') ? '' : '\n', joined, joined.at(-1)?.endsWith('\n') ? '' : '\n')
}

function sameAttributes(a: Attributes, b: Attributes, defaults: Attributes): boolean {
  return sameJson(withoutDefaults(a, defaults), withoutDefaults(b, defaults))
}

function write(type: BlockType, content: BlockContent): Pick<Block, 'attributes' | 'parts'> {
  const { values } = content
  // The defaults go behind, so that a new block is written in the order of its values.
  const { attributes, parts } = type.write({ ...content, values: inOrderOf({ ...type.defaults, ...values }, values) })
  return { attributes, parts: withLines(parts) }
}

function outerClasses(parts: Block['parts']): string[] {
  const tag = tokenize(parts[0] ?? '').find(({ kind }) => kind === 'open')
  return tag?.kind === 'open' ? readClasses(tag.attributes.class) : []
}

/** With the classes that only the outer tag of the block has. WordPress takes them for ones that somebody typed in, too. */
function withOuterClasses(type: BlockType, content: BlockContent, written: Block['parts'], parts: Block['parts']): BlockContent {
  if (!type.supports.includes('className')) return content
  const known = new Set(outerClasses(written))
  const others = outerClasses(parts).filter((name) => !known.has(name))
  if (others.length === 0) return content
  const { className } = content.values
  const names = [...(typeof className === 'string' ? readClasses(className) : []), ...others]
  return { ...content, values: { ...content.values, className: names.join(' ') } }
}

/** `null` when this type would not write the same block again. */
function openToday(type: BlockType, block: Block): BlockContent | null {
  if (block.name !== type.name || isUnreadable(block)) return null
  const read = type.read(block)
  if (!read) return null
  const written = write(type, read)
  // Older texts have the anchor only in the markup. There it is compared, too.
  const { anchor, ...others } = written.attributes
  const attributes = Object.hasOwn(block.attributes, 'anchor') ? written.attributes : others
  const content = withOuterClasses(type, read, written.parts, block.parts)
  const parts = content === read ? written.parts : write(type, content).parts
  const comesBack = sameAttributes(attributes, block.attributes, type.defaults)
    && sameMarkup(parts, block.parts)
    && read.children.length === block.children.length
    && read.children.every((child, index) => child === block.children[index])
  return comesBack ? content : null
}

/** A class that only the markup says stays there until somebody changes the classes. */
function withClassName(attributes: Attributes, before: Attributes, old: Attributes): Attributes {
  if (!sameJson(attributes.className, before.className)) return attributes
  const { className: _, ...others } = attributes
  return old.className === undefined ? others : { ...others, className: old.className }
}

/**
 * What somebody can edit in a block. `null` when this type would not write the same block again, and does not know it
 * from an older version either.
 */
export function openBlock(type: BlockType, block: Block): BlockContent | null {
  if (block.name !== type.name || isUnreadable(block)) return null
  return openToday(type, block) ?? type.readOlder?.(block) ?? null
}

const sameContent = (a: BlockContent, b: BlockContent): boolean => sameJson(a as unknown as Json, b as unknown as Json)

/** Writes a block. With the `block` it was opened from, what did not change keeps its exact text. */
export function closeBlock(type: BlockType, content: BlockContent, block?: Block): Block {
  const written = write(type, content)
  const opened = block && openToday(type, block)
  if (!block || !opened) {
    // A block of an older version is written in the way of today, but only when somebody changed it.
    const older = block && openBlock(type, block)
    if (block && older && sameContent(older, content)) return block
    const attributes = older ? inOrderOf(written.attributes, block.attributes) : written.attributes
    return { name: type.name, attributes: inTypeOrder(type, withoutDefaults(attributes, type.defaults)), parts: written.parts, children: content.children }
  }
  const before = write(type, opened)
  return changeBlock(block, {
    attributes: sameAttributes(written.attributes, before.attributes, type.defaults)
      ? block.attributes
      : inTypeOrder(type, withoutDefaults(inOrderOf(withClassName(written.attributes, before.attributes, block.attributes), block.attributes), type.defaults, block.attributes)),
    parts: changeMarkup(block.parts, before.parts, written.parts),
    children: content.children,
  })
}
