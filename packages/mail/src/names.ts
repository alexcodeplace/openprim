import { parseAddress } from './address.js'

/** The name as people read it, without the quotes that an app may have put around it, and the address. */
function parts(raw: string): [name: string, email: string] {
  const { name = '', email } = parseAddress(raw)
  const inside = /^"((?:[^"\\]|\\.)*)"$/.exec(name)?.[1]
  return [inside === undefined ? name : inside.replace(/\\(.)/g, '$1'), email]
}

/** In a list of addresses these end one or open something. In quotes they are part of the name. */
const PUNCTUATION = /[()<>[\]:;@\\,."]/

/** `"Lovelace, Ada" <ada@example.com>`. A name without punctuation stays as it is. */
export function quoted(raw: string): string {
  const [name, email] = parts(raw)
  return PUNCTUATION.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}" <${email}>` : raw
}

/**
 * A name with other letters than ASCII in encoded words (RFC 2047). A word has 75 characters at most, so 45 bytes of the name,
 * and never half a letter. A name in ASCII stays as it is.
 */
export function encoded(raw: string): string {
  const [name, email] = parts(raw)
  if (/^[ -~]*$/.test(name)) return raw
  const words: string[] = []
  let word = ''
  for (const letter of name) {
    const bytes = String.fromCharCode(...new TextEncoder().encode(letter))
    if (word.length + bytes.length > 45) {
      words.push(word)
      word = ''
    }
    word += bytes
  }
  return `${[...words, word].map((part) => `=?UTF-8?B?${btoa(part)}?=`).join(' ')} <${email}>`
}
