import { escapeAttribute, readClasses, tokenize, VOID_ELEMENTS, type HtmlTag } from './html/index.js'
import { readBlocks } from './read.js'
import { layoutClasses } from './supports/layout.js'
import { valueAt } from './supports/values.js'
import type { Block } from './types.js'

export interface RenderOptions {
  /**
   * The HTML of a block that the server fills, already clean. It is asked for every block. `null` shows what the content
   * has. What the block says in `attributes` comes from whoever wrote the text, so escape it.
   */
  dynamic?(block: Block): string | null | undefined | Promise<string | null | undefined>
}

/** A block can be left out on some screens. The styles of the page do that, by these classes. */
function screenClasses({ attributes }: Block): string[] {
  return ['mobile', 'tablet', 'desktop'].filter((screen) => valueAt(attributes, 'metadata', 'blockVisibility', 'viewport', screen) === false).map((screen) => `wp-block-hidden-${screen}`)
}

/** The source of the tag with more classes. Everything else in it stays as it was written. */
function addClasses(tag: HtmlTag, classes: readonly string[]): string {
  const [from, to] = tag.classAt ?? [tag.name.length + 1, tag.name.length + 1]
  const names = escapeAttribute([...new Set([...readClasses(tag.attributes.class), ...classes])].join(' '))
  return `${tag.source.slice(0, from)}${tag.classAt ? '' : ' '}class="${names}"${tag.source.slice(to)}`
}

/** Adds the classes to the element in which the children stand, or to the first one when there are none or `isOuter` says so. */
function withClasses(parts: readonly (string | null)[], classes: readonly string[], isOuter = false): readonly (string | null)[] {
  const first = parts[0]
  if (classes.length === 0 || typeof first !== 'string') return parts
  const tokens = tokenize(first)
  const open: number[] = []
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'close') open.pop()
    else if (token.kind === 'open' && !token.slash && !VOID_ELEMENTS.has(token.name)) open.push(index)
  }
  const at = parts.length > 1 && !isOuter ? open.at(-1) : tokens.findIndex((token) => token.kind === 'open')
  const tag = at === undefined ? undefined : tokens[at] as HtmlTag | undefined
  if (!tag) return parts
  const sources = tokens.map((token) => (token === tag ? addClasses(tag, classes) : token.source))
  return [sources.join(''), ...parts.slice(1)]
}

/**
 * The HTML of the page, without markers. The blocks get the classes of their layout, because only the marker says it, and
 * those that somebody has hidden are left out. The markup is shown as it is, so clean it before with `cleanBlocks`.
 */
export async function renderBlocks(content: string, options: RenderOptions = {}): Promise<string> {
  const html: string[] = []
  const next: (string | Block)[] = readBlocks(content).reverse()
  for (let piece = next.pop(); piece !== undefined; piece = next.pop()) {
    if (typeof piece === 'string') {
      html.push(piece)
      continue
    }
    if (valueAt(piece.attributes, 'metadata', 'blockVisibility') === false) continue
    const answer = piece.name === null ? null : options.dynamic?.(piece)
    const filled = typeof answer === 'object' && answer !== null ? await answer : answer
    if (typeof filled === 'string') {
      html.push(withClasses([filled], screenClasses(piece), true)[0] ?? '')
      continue
    }
    let child = 0
    const pieces: (string | Block)[] = []
    for (const part of withClasses(withClasses(piece.parts, layoutClasses(piece)), screenClasses(piece), true)) pieces.push(part ?? piece.children[child++]!)
    for (const inner of pieces.reverse()) next.push(inner)
  }
  return html.join('')
}
