import { isBlank, openTag, readClasses, sameMarkup, type HtmlElement, type HtmlNode, type TagAttributes } from '../html/index.js'
import { closeBlock, openBlock } from '../open.js'
import { markerValues, presetName, readSupports, valueAt, writeSupports } from '../supports/index.js'
import type { Attributes, Block, BlockType } from '../types.js'

type Dressed = Pick<BlockType, 'supports' | 'alignments'>

const offers = (type: Dressed, side: unknown): boolean => !type.alignments || type.alignments.some((offered) => offered === side)

/** The attributes of the outer element. A place that the type does not offer gets no class. */
export function dress(type: Dressed, values: Attributes, own?: TagAttributes): TagAttributes {
  return writeSupports(type.supports, offers(type, values.align) ? values : markerValues(values, ['align']), own)
}

/** The elements that a box may be. A marker is never cleaned, and could also name a script or a style. */
const BOXES: ReadonlySet<string> = new Set(['div', 'header', 'main', 'section', 'article', 'aside', 'footer', 'nav', 'figure', 'ul', 'ol', 'li'])

/** The element that `tagName` in a marker asks for. */
export const boxTag = ({ tagName }: Attributes): string => (typeof tagName === 'string' && BOXES.has(tagName) ? tagName : 'div')

const classesOf = (attributes: TagAttributes): string[] => readClasses(typeof attributes.class === 'string' ? attributes.class : undefined)

/** `textShadow` names a shadow of the theme for the letters of a paragraph or a heading. */
export function shadowClass({ textShadow }: Attributes): string | undefined {
  const name = presetName(textShadow)
  return name && `has-${name}-text-shadow`
}

/** Without its class, a shadow in the marker does nothing, and WordPress drops it. */
export const withShownShadow = (attributes: Attributes, element: HtmlElement): Attributes => (
  classesOf(element.attributes).includes(shadowClass(attributes) ?? '') ? attributes : markerValues(attributes, ['textShadow'])
)

/** Older texts align a text with `align`, which now places the block beside others. */
function withTextAlign(type: Dressed, values: Attributes, classes: readonly string[]): Attributes {
  const { align } = values
  const isOlder = type.supports.includes('textAlign') && typeof align === 'string' && !offers(type, align)
  if (!isOlder || !classes.includes(`has-text-align-${align}`)) return values
  const style = values.style as Attributes | undefined
  return {
    ...markerValues(values, ['align']),
    style: { ...style, typography: { ...(valueAt(values, 'style', 'typography') as Attributes | undefined), textAlign: align } },
  }
}

/** What a marker calls by the name of a preset, and how the class for it ends. */
const PRESETS = [
  ['textColor', 'color'], ['backgroundColor', 'background-color'], ['borderColor', 'border-color'], ['fontSize', 'font-size'], ['fontFamily', 'font-family'],
] as const

/** The classes of today for those that have a name as it stands in the marker, such as `has-accent1-color`. WordPress takes both. */
const cutClasses = (values: Attributes, classes: readonly string[]): string[] => PRESETS.flatMap(([name, end]) => {
  const preset = values[name]
  return typeof preset === 'string' && classes.includes(`has-${preset}-${end}`) ? [`has-${presetName(preset)}-${end}`] : []
})

/**
 * The settings of an outer element that was not written in the way of today: without the class of the block, with classes
 * that somebody typed into the markup, with empty attributes, with uncut names of presets, or aligned as in older
 * versions. `own` is what the type writes besides the settings. `null` when the element says something else.
 */
export function olderSettings(type: Dressed, attributes: Attributes, element: HtmlElement, own: TagAttributes = {}): Attributes | null {
  const classes = classesOf(element.attributes)
  const { className, ...others } = withTextAlign(type, readSupports(type.supports, attributes, element), classes)
  const known = new Set(classesOf(dress(type, others, own)))
  const named = readClasses(typeof className === 'string' ? className : undefined)
  const added = new Set(classes.filter((name) => !known.has(name)))
  const typed = [...new Set([...named.filter((name) => added.has(name)), ...added])]
  const values: Attributes = typed.length > 0 ? { ...others, className: typed.join(' ') } : others

  const written = dress(type, values, own)
  const found = Object.entries(element.attributes).flatMap(([name, value]): [string, string | true][] => {
    if (written[name] === true) return [[name, true]]
    return value === '' && written[name] === undefined ? [] : [[name, value]]
  })
  const cut = cutClasses(others, classes).filter((name) => known.has(name))
  const all = [...classesOf(own), ...classes, ...cut].join(' ')
  const tag = { ...Object.fromEntries(found), class: all || undefined }
  return sameMarkup([openTag('div', written)], [openTag('div', tag)]) ? values : null
}

/** The block for an element that has none, as in a list of an older version. `null` when the type does not know it. */
export function blockFor(type: BlockType, element: HtmlElement, attributes: Attributes = {}): Block | null {
  if (element.outer === null) return null
  const content = openBlock(type, { name: type.name, attributes, parts: [element.outer], children: [] })
  return content && closeBlock(type, content)
}

/** White space between elements. */
export const isGap = (node: HtmlNode): boolean => node.kind === 'text' && isBlank(node.source)

/** Whether there is nothing but children, so that nothing gets lost when only they are taken. */
export const hasOnlyChildren = (nodes: readonly HtmlNode[]): boolean => nodes.every((node) => node.kind === 'place' || isGap(node))
