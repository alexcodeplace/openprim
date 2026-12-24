import { isBlank, onlyElement, onlyElements, readClasses, readMarkup, readStyle, tokenize, writeStyle, type HtmlElement, type HtmlNode, type TagAttributes } from '../html/index.js'
import { writeSupports } from '../supports/index.js'
import { isButtonAddress } from '../table/address.js'
import { dress } from '../text/settings.js'
import type { Alignment, Attributes, Block, BlockContent, BlockType, Json, Support } from '../types.js'

/**
 * The address of a picture, a film or a file, when a page may load it: over http or https, or from the same site.
 * `undefined` for every other one, such as a script.
 */
export function mediaAddress(address: Json | undefined): string | undefined {
  if (typeof address !== 'string' || address === '') return undefined
  // Browsers skip white space and control characters, so they cannot hide a name in front of the colon.
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(address.replace(/[\u0000-\u0020]+/g, ''))?.[1]?.toLowerCase()
  return scheme === undefined || scheme === 'http' || scheme === 'https' ? address : undefined
}

/** The same for a picture, which can also stand in the address itself. Only as a bitmap, because an SVG or HTML can do more than show something. */
export function pictureAddress(address: Json | undefined): string | undefined {
  return typeof address === 'string' && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(address) ? address : mediaAddress(address)
}

/** Where a click on a picture may lead: also to a mail or a call. */
export const linkAddress = (address: Json | undefined): string | undefined => (typeof address === 'string' && isButtonAddress(address) ? address : undefined)

/** For addresses that stand only in the marker, where no markup shows that one was left out. */
export const areMediaAddresses = (...addresses: readonly (Json | undefined)[]): boolean => addresses.every((address) => isOneOf(mediaAddress, address))
export const isPictureAddress = (address: Json | undefined): boolean => isOneOf(pictureAddress, address)
const isOneOf = (read: typeof mediaAddress, address: Json | undefined): boolean => typeof address !== 'string' || address === '' || read(address) !== undefined

export const textIn = (value: Json | undefined): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

/** What the library calls a file, as a class. */
export const idClass = (id: Json | undefined): string | undefined => (typeof id === 'number' ? `wp-image-${id}` : undefined)

export const classesOf = (...names: readonly (string | false | undefined)[]): string | undefined => names.filter(Boolean).join(' ') || undefined

export function styleOf(declared: { readonly [name: string]: string | undefined }): string | undefined {
  return writeStyle(Object.entries(declared).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const])))
}

/** The point of a picture that stays in sight, as CSS. */
export function focalPosition(point: Json | undefined): string | undefined {
  if (typeof point !== 'object' || point === null || Array.isArray(point)) return undefined
  const { x, y } = point as Attributes
  return typeof x === 'number' && typeof y === 'number' ? `${Math.round(x * 100)}% ${Math.round(y * 100)}%` : undefined
}

/** The values that only the markup says. A missing attribute has no value. */
export function valuesFrom(element: HtmlElement | null | undefined, names: { readonly [value: string]: string }): Attributes {
  return Object.fromEntries(Object.entries(names).flatMap(([value, attribute]) => {
    const found = element?.attributes[attribute]
    return found === undefined ? [] : [[value, found]]
  }))
}

/** Attributes that say yes by being there. */
export function switchesFrom(element: HtmlElement | null | undefined, names: { readonly [value: string]: string }): Attributes {
  return Object.fromEntries(Object.entries(names).flatMap(([value, attribute]) => (element?.attributes[attribute] === undefined ? [] : [[value, true]])))
}

const SIDES: readonly Alignment[] = ['left', 'center', 'right', 'wide', 'full']
const DECLARING: readonly Support[] = ['border', 'color', 'dimensions', 'spacing', 'typography', 'shadow']

/**
 * The attributes of the outer element. WordPress writes every declaration that `style` has, but classes only for the
 * settings that a block offers. The declarations of the block itself, in `own`, stand behind them. `elsewhere` are the
 * settings that another element shows.
 */
export function outerAttributes(type: Pick<BlockType, 'supports' | 'alignments'>, values: Attributes, own: TagAttributes, elsewhere: readonly Support[] = []): TagAttributes {
  const here = (supports: readonly Support[]) => supports.filter((support) => !elsewhere.includes(support))
  return {
    ...dress({ supports: here(type.supports), alignments: type.alignments ?? SIDES }, values, own),
    style: [writeSupports(here(DECLARING), values).style, own.style].filter(Boolean).join(';') || undefined,
  }
}

/** Attributes that lead somewhere, or that change one that does, as in an animation. */
const LEADING: ReadonlySet<string> = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'data', 'from', 'to', 'values'])

/** Whether markup runs something, or leads to an address that could. A block with that stays closed. */
const runs = (markup: string): boolean => tokenize(markup).some((token) => (
  token.kind === 'open' && (token.name === 'script' || Object.entries(token.attributes).some(([name, value]) => (
    name.startsWith('on') || name === 'srcdoc' || (LEADING.has(name) && value !== '' && !isButtonAddress(value))
  )))
))

/** Markup that a block keeps without knowing it. `null` when that is not possible. */
function keptMarkup(nodes: readonly HtmlNode[]): string | null {
  const sources = nodes.map((node) => (node.kind === 'element' ? node.outer : node.kind === 'place' ? null : node.source))
  const markup = sources.join('')
  if (sources.includes(null) || runs(markup)) return null
  return isBlank(markup) ? '' : markup
}

/** The values for what a player says beside its settings. Only the markup has them. */
export const KEPT = ['otherAttributes', 'otherMarkup']

/** Attributes that no setting stands for, and `nodes` for browsers that cannot play it. `null` when that is not possible. */
export function keptBy(player: HtmlElement, known: readonly string[], nodes: readonly HtmlNode[] = player.nodes): Attributes | null {
  const others = Object.fromEntries(Object.entries(player.attributes).filter(([name]) => !known.includes(name)))
  const markup = keptMarkup(nodes)
  if (markup === null || Object.keys(others).some((name) => name.startsWith('on'))) return null
  return { ...(Object.keys(others).length > 0 ? { otherAttributes: others } : {}), ...(markup ? { otherMarkup: markup } : {}) }
}

export interface MediaFigure {
  readonly figure: HtmlElement
  /** Everything in it but the caption. */
  readonly inside: readonly HtmlElement[]
  readonly caption: string
}

/** A figure with something to see or to hear, and maybe a caption behind it. */
export function readFigure(element: HtmlElement | null): MediaFigure | null {
  const inside = element?.name === 'figure' ? onlyElements(element.nodes) : null
  if (!element || !inside) return null
  const last = inside.at(-1)
  if (last?.name !== 'figcaption') return { figure: element, inside, caption: '' }
  return last.inner === null ? null : { figure: element, inside: inside.slice(0, -1), caption: last.inner }
}

export const figureOf = (block: Block): MediaFigure | null => readFigure(onlyElement(readMarkup(block.parts)))

const SWITCHES = new Set(['autoplay', 'controls', 'download', 'loop', 'muted', 'playsinline'])
const MAY_BE_EMPTY = new Set(['alt', 'href', 'id', 'rel', 'target', 'title'])

/** Everything that markup says: its words, and each class, declaration and attribute. */
function factsOf(parts: Block['parts']): Set<string> {
  const facts = new Set<string>()
  for (const token of parts.flatMap((part) => tokenize(part ?? ''))) {
    if (token.kind === 'close') continue
    if (token.kind !== 'open') {
      if (!isBlank(token.source)) facts.add(token.source.trim())
      continue
    }
    for (const [name, value] of Object.entries(token.attributes)) {
      if (name === 'class') for (const one of readClasses(value)) facts.add(`class ${one}`)
      else if (name === 'style') for (const [declared, how] of readStyle(value)) facts.add(`style ${declared}:${how}`)
      else if (SWITCHES.has(name)) facts.add(name)
      else if (value !== '' || !MAY_BE_EMPTY.has(name)) facts.add(`${name}=${value}`)
    }
  }
  return facts
}

/**
 * What a type read from a block of an older version, with the classes that somebody typed into the outer element.
 * `null` when the block of today would not say everything that the old one says. `isKnown` names what may go, because
 * the values have it already or it never meant anything. A fact looks like `src=a.png`, `class wide` or `style width:3px`.
 */
export function olderContent(type: BlockType, block: Block, content: BlockContent, isKnown: (fact: string) => boolean = () => false): BlockContent | null {
  const old = new Set(block.children)
  const made = content.children.filter((child) => !old.has(child)).flatMap(({ parts }) => parts)
  const written = (values: Attributes) => factsOf([...type.write({ ...content, values: { ...type.defaults, ...values } }).parts, ...made])

  const now = written(content.values)
  const outer = onlyElement(readMarkup(block.parts))
  const typed = readClasses(outer?.attributes.class).filter((name) => !now.has(`class ${name}`) && !isKnown(`class ${name}`))
  const { className } = content.values
  const values: Attributes = typed.length > 0
    ? { ...content.values, className: [...readClasses(typeof className === 'string' ? className : undefined), ...typed].join(' ') }
    : content.values

  const kept = typed.length > 0 ? written(values) : now
  return [...factsOf(block.parts)].every((fact) => kept.has(fact) || isKnown(fact)) ? { ...content, values } : null
}
