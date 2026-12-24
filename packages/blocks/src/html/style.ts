/** The declarations of a `style` attribute, in their order. */
export function readStyle(style: string): [name: string, value: string][] {
  const declarations: [string, string][] = []
  let quote = ''
  let depth = 0
  let start = 0
  let colon = -1
  for (let at = 0; at <= style.length; at++) {
    const character = style[at]
    if (at === style.length || (character === ';' && !quote && depth === 0)) {
      if (colon >= 0) declarations.push([style.slice(start, colon).trim(), style.slice(colon + 1, at).trim()])
      else if (style.slice(start, at).trim()) declarations.push([style.slice(start, at).trim(), ''])
      start = at + 1
      colon = -1
    } else if (character === '\\' && at + 1 < style.length) at++
    else if (quote) quote = character === quote ? '' : quote
    else if (character === '"' || character === "'") quote = character
    else if (character === '(') depth++
    else if (character === ')') depth = Math.max(0, depth - 1)
    else if (character === ':' && colon < 0) colon = at
  }
  return declarations
}

export function writeStyle(declarations: readonly (readonly [name: string, value: string])[]): string | undefined {
  return declarations.length > 0 ? declarations.map(([name, value]) => `${name}:${value}`).join(';') : undefined
}

export function readClasses(value: string | undefined): string[] {
  return value?.split(/[\t\n\f\r ]+/).filter(Boolean) ?? []
}
