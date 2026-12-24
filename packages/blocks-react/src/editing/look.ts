import type { Attributes, BlockType, Json, Support } from '@openprim/blocks'

/* The look of a block, which can be put on another one. What only one kind of block has, such as a first big letter, is not part of it. */

const NAMES: { readonly [support in Support]?: readonly string[] } = {
  className: ['className'],
  color: ['textColor', 'backgroundColor', 'gradient'],
  typography: ['fontSize', 'fontFamily'],
  border: ['borderColor'],
}
/** The same in `style`. */
const PARTS: { readonly [support in Support]?: readonly string[] } = {
  color: ['color', 'elements'],
  spacing: ['spacing'],
  border: ['border'],
  shadow: ['shadow'],
  dimensions: ['dimensions'],
}

type Changes = Record<string, Json | undefined>

const objectOf = (value: Json | undefined): Attributes => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Attributes) : {})
const filled = (changes: Changes): Attributes | undefined => {
  const entries = Object.entries(changes).filter((entry): entry is [string, Json] => entry[1] !== undefined)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** The changes that make a block look like another one, as far as its type has the settings for it. */
export function lookFrom({ supports }: BlockType, values: Attributes, source: Attributes): Changes {
  const [own, other] = [objectOf(values.style), objectOf(source.style)]
  const [ownLetters, otherLetters] = [objectOf(own.typography), objectOf(other.typography)]
  const letters: Changes = supports.includes('typography') ? { ...otherLetters } : { ...ownLetters }
  letters.textAlign = (supports.includes('textAlign') ? otherLetters : ownLetters).textAlign
  const style: Changes = { ...own, typography: filled(letters) }
  const changes: Changes = {}
  for (const support of supports) {
    for (const name of NAMES[support] ?? []) changes[name] = source[name]
    for (const part of PARTS[support] ?? []) style[part] = other[part]
  }
  return { ...changes, style: filled(style) }
}
