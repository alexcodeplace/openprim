import { isBlank, tokenize, VOID_ELEMENTS, type HtmlAttributes } from './tokens.js'

export interface HtmlElement {
  readonly kind: 'element'
  readonly name: string
  /** The first one of each name, with its value decoded. */
  readonly attributes: HtmlAttributes
  readonly nodes: readonly HtmlNode[]
  /** The exact markup inside. `null` when a child block stands in it. */
  readonly inner: string | null
  /** The same with its own tags. */
  readonly outer: string | null
}

export type HtmlNode =
  | HtmlElement
  | { readonly kind: 'text' | 'comment'; readonly source: string }
  /** Where a child block stands. */
  | { readonly kind: 'place' }

interface OpenElement {
  readonly name: string
  readonly attributes: HtmlAttributes
  readonly nodes: HtmlNode[]
  readonly part: number
  /** Where it starts in its part, and where its inside does. */
  readonly from: number
  readonly start: number
}

/** No text is nested as deep as this. Deeper ones are only there to break what walks through them. */
const MAX_DEPTH = 100

/**
 * Reads the parts of a block as a tree. It repairs nothing: markup in which a tag has no end, or not where it belongs,
 * gives `null`. A browser would move things there, and the block would not come back the same. So does markup that is
 * nested too deep.
 */
export function readMarkup(parts: readonly (string | null)[]): HtmlNode[] | null {
  const root: HtmlNode[] = []
  const open: OpenElement[] = []
  let nodes = root
  let drawings = 0

  for (const [index, part] of parts.entries()) {
    if (part === null) {
      nodes.push({ kind: 'place' })
      continue
    }
    let end = 0
    for (const token of tokenize(part)) {
      const start = end
      end += token.source.length
      if (token.kind === 'broken') return null
      if (token.kind === 'open') {
        const { name, attributes } = token
        const isDrawing = name === 'svg' || name === 'math'
        if (VOID_ELEMENTS.has(name) || (token.slash && (isDrawing || drawings > 0))) {
          nodes.push({ kind: 'element', name, attributes, nodes: [], inner: '', outer: token.source })
          continue
        }
        if (open.length === MAX_DEPTH) return null
        if (isDrawing) drawings++
        nodes = []
        open.push({ name, attributes, nodes, part: index, from: start, start: end })
      } else if (token.kind === 'close') {
        const element = open.pop()
        if (element?.name !== token.name) return null
        if (element.name === 'svg' || element.name === 'math') drawings--
        nodes = open.at(-1)?.nodes ?? root
        nodes.push({
          kind: 'element',
          name: element.name,
          attributes: element.attributes,
          nodes: element.nodes,
          inner: element.part === index ? part.slice(element.start, start) : null,
          outer: element.part === index ? part.slice(element.from, end) : null,
        })
      } else {
        nodes.push({ kind: token.kind === 'comment' ? 'comment' : 'text', source: token.source })
      }
    }
  }
  return open.length > 0 ? null : root
}

/** The elements, or `null` when something else than white space stands between them. */
export function onlyElements(nodes: readonly HtmlNode[]): HtmlElement[] | null {
  const elements: HtmlElement[] = []
  for (const node of nodes) {
    if (node.kind === 'element') elements.push(node)
    else if (node.kind !== 'text' || !isBlank(node.source)) return null
  }
  return elements
}

/** The one element, or `null` when there is not exactly one, or something else next to it. */
export function onlyElement(nodes: readonly HtmlNode[] | null): HtmlElement | null {
  const elements = nodes && onlyElements(nodes)
  return elements?.length === 1 ? elements[0]! : null
}
