import { decodeHTMLAttribute } from 'entities/decode'

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;', '\r': '&#13;' }

/** The value of an attribute as a browser reads it. */
export function decodeAttribute(value: string): string {
  return decodeHTMLAttribute(value.replace(/\r\n?/g, '\n'))
}

export function escapeAttribute(value: string): string {
  return value.replace(/[&"<>\r]/g, (character) => ESCAPES[character]!)
}
