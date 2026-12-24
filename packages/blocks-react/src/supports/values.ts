import type { Attributes, Json } from '@openprim/blocks'

/** The value at the end of a path such as `['style', 'color', 'text']`. */
export function valueAt(values: Attributes, path: readonly string[]): Json | undefined {
  let found: Json | undefined = values
  for (const name of path) {
    if (typeof found !== 'object' || found === null || Array.isArray(found)) return undefined
    found = (found as Attributes)[name]
  }
  return found
}

export const textAt = (values: Attributes, ...path: string[]): string => {
  const found = valueAt(values, path)
  return typeof found === 'string' || typeof found === 'number' ? String(found) : ''
}

/** An object with another value at the end of a path. What that leaves empty goes, too. */
function withValue(values: Attributes, [name, ...path]: readonly string[], value: Json | undefined): Attributes {
  const { [name!]: before, ...others } = values
  let next = value
  if (path.length > 0) {
    const inner = withValue(typeof before === 'object' && before !== null && !Array.isArray(before) ? (before as Attributes) : {}, path, value)
    next = Object.keys(inner).length > 0 ? inner : undefined
  }
  if (next === undefined) return others
  return before === undefined ? { ...values, [name!]: next } : Object.fromEntries(Object.entries(values).map(([key, old]) => [key, key === name ? next! : old]))
}

/** What `setValues` needs for one setting, however deep it stands. */
export function changeAt(values: Attributes, path: readonly string[], value: Json | undefined): { readonly [name: string]: Json | undefined } {
  const [name] = path
  return { [name!]: withValue(values, path, value)[name!] }
}

/** `var:preset|color|red` is how the content writes a choice of the theme. */
export const presetValue = (kind: string, slug: string): string => `var:preset|${kind}|${slug}`
export const presetSlug = (value: string, kind: string): string | undefined => (value.startsWith(`var:preset|${kind}|`) ? value.split('|')[2] : undefined)

/** The same as CSS. */
export const asCss = (value: string): string => value.replace(/^var:([\w|-]+)$/, (_, path: string) => `var(--wp--${path.replaceAll('|', '--')})`)
