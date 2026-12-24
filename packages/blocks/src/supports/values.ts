import type { Attributes, Json } from '../types.js'

/** What stands at `path`, as in `valueAt(values, 'style', 'color', 'text')`. */
export function valueAt(values: Attributes, ...path: readonly string[]): Json | undefined {
  let value: Json | undefined = values
  for (const name of path) {
    if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, name)) return undefined
    value = (value as Attributes)[name]
  }
  return value
}

/** Names of presets stand in classes in lower case, with hyphens between words and numbers. Other letters than a to z get lost. */
export function presetName(value: Json | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g)?.join('-').toLowerCase()
}

/** The values with only some of the settings in one group of `style`. */
export function pick(values: Attributes, group: string, isKept: (name: string) => boolean): Attributes {
  const settings = valueAt(values, 'style', group)
  if (typeof settings !== 'object' || settings === null) return values
  return {
    ...values,
    style: { ...(values.style as Attributes), [group]: Object.fromEntries(Object.entries(settings).filter(([name]) => isKept(name))) },
  }
}

/** The pieces of a value: a text in quotes, an address without quotes, the beginning of a broken one, a comment, or one character. */
const PIECES = /"(?:[^"\\\n\r\f]|\\[^\n\r\f])*"|'(?:[^'\\\n\r\f]|\\[^\n\r\f])*'|url\([ \t\n\r\f]*(?:(?:[^ \t\n\r\f"'()\\]+[ \t\n\r\f]*)?\)|(?![ \t\n\r\f"']))|\/\*|[^]/gi

/** What ends a declaration, or takes in the ones after it. */
const BREAKS = /^(?:[;"'\\{}[\]]|\/\*|url\([^)]*)$/i

function staysInDeclaration(value: string): boolean {
  let depth = 0
  for (const [piece] of value.matchAll(PIECES)) {
    if (BREAKS.test(piece)) return false
    if (piece === '(') depth++
    else if (piece === ')' && --depth < 0) return false
  }
  return depth === 0
}

/**
 * A value for a declaration. `var:preset|color|red` is how the marker names a preset. `undefined` for a value that would
 * change other declarations, too.
 */
export function cssValue(value: Json | undefined, unit: 'px' | '' = 'px'): string | undefined {
  if (typeof value === 'number') return value === 0 ? '0' : `${value}${unit}`
  if (typeof value !== 'string' || value === '') return undefined
  const css = value.startsWith('var:') ? `var(--wp--${value.slice(4).split('|').join('--')})` : value
  return staysInDeclaration(css) ? css : undefined
}
