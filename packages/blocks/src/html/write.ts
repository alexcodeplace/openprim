import { escapeAttribute } from './escape.js'
import { VOID_ELEMENTS } from './tokens.js'

/** `true` writes only the name. `false`, `null` and `undefined` leave the attribute out. */
export type TagAttributes = { readonly [name: string]: string | number | boolean | null | undefined }

export function openTag(name: string, attributes: TagAttributes = {}): string {
  let tag = `<${name}`
  for (const [attribute, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue
    tag += value === true ? ` ${attribute}` : ` ${attribute}="${escapeAttribute(String(value))}"`
  }
  return tag + (VOID_ELEMENTS.has(name) ? '/>' : '>')
}

export function closeTag(name: string): string {
  return `</${name}>`
}

/** An element with `inner` in it, which is HTML already. */
export function element(name: string, attributes: TagAttributes = {}, inner = ''): string {
  return VOID_ELEMENTS.has(name) ? openTag(name, attributes) : openTag(name, attributes) + inner + closeTag(name)
}

/** Joins pieces of markup and places of children to the parts of a block. */
export function toParts(...pieces: readonly (string | null | readonly (string | null)[])[]): (string | null)[] {
  const parts: (string | null)[] = []
  for (const piece of pieces.flat()) {
    const last = parts.at(-1)
    if (piece !== null && typeof last === 'string') parts[parts.length - 1] = last + piece
    else if (piece !== '') parts.push(piece)
  }
  return parts
}

/** The places of `count` children, with an empty line between them. */
export function childPlaces(count: number): (string | null)[] {
  return Array.from({ length: Math.max(0, count * 2 - 1) }, (_, index) => (index % 2 === 0 ? null : '\n\n'))
}
