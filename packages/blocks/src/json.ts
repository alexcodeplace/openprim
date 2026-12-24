import type { Attributes, Json } from './types.js'

/** No setting is nested as deep as this. Deeper ones are only there to break what reads them. */
const MAX_DEPTH = 200

function isDeep(json: string): boolean {
  let depth = 0
  let inText = false
  for (let at = 0; at < json.length; at++) {
    const character = json[at]
    if (inText) {
      if (character === '\\') at++
      else if (character === '"') inText = false
    } else if (character === '"') inText = true
    else if (character === '{' || character === '[') {
      if (++depth > MAX_DEPTH) return true
    } else if (character === '}' || character === ']') depth--
  }
  return false
}

/** `null` when it cannot be read. */
export function readAttributes(json: string): Attributes | null {
  if (isDeep(json)) return null
  try {
    return JSON.parse(json) as Attributes
  } catch {
    return null
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  '--': '\\u002d\\u002d', '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\\"': '\\u0022', '\\\\': '\\u005c',
}

/** JSON that can stand in a comment, with the same characters escaped as WordPress does. */
export function writeAttributes(attributes: Attributes): string {
  // The first choice takes each escape whole, so that a quote after an escaped backslash still ends the text.
  return JSON.stringify(attributes).replace(/\\.|--|[<>&]/g, (found) => ESCAPES[found] ?? found)
}

function isRecord(value: Json | undefined): value is Attributes {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The order of names does not count. */
export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameJson(value, b[index]))
  if (!isRecord(a) || !isRecord(b)) return false
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && sameJson(a[name], b[name]))
}

function inOrder(value: Json, old: Json | undefined): Json {
  return isRecord(value) && isRecord(old) ? inOrderOf(value, old) : value
}

/** The names that `old` has stand where they stood, and new ones come after them. */
export function inOrderOf(values: Attributes, old: Attributes): Attributes {
  const names = [
    ...Object.keys(old).filter((name) => Object.hasOwn(values, name)),
    ...Object.keys(values).filter((name) => !Object.hasOwn(old, name)),
  ]
  return Object.fromEntries(names.map((name) => [name, inOrder(values[name]!, old[name])]))
}
