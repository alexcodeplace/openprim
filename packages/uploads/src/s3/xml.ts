/** An element in an answer of S3. `text` is its own text, without the text of its children. */
export interface XmlElement {
  name: string
  text: string
  children: XmlElement[]
}

const TOKEN = /<\?xml[^<>]*\?>|<!--(?:[^-]|-(?!->))*-->|<!\[CDATA\[([^]*?)\]\]>|<(\/?)(?:[\w.-]+:)?([\w.-]+)(?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>|([^<]+)/y
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const MAX_DEPTH = 16

function unreadable(): SyntaxError {
  return new SyntaxError('This is not the XML that S3 sends')
}

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-fA-F]{1,6})|(\w+));|&/g, (_all, decimal?: string, hex?: string, name?: string) => {
    const point = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined
    if (point !== undefined && point <= 0x10ffff) return String.fromCodePoint(point)
    if (name === undefined || !Object.hasOwn(NAMED, name)) throw unreadable()
    return NAMED[name]!
  })
}

/** Reads the small part of XML that S3 uses. Anything else, such as a doctype or an entity of its own, is refused. */
export function readXml(source: string): XmlElement {
  const root: XmlElement = { name: '', text: '', children: [] }
  const open = [root]
  const token = new RegExp(TOKEN)
  while (token.lastIndex < source.length) {
    const found = token.exec(source)
    if (!found) throw unreadable()
    const [, cdata, closing, name, empty, text] = found
    const top = open.at(-1)!
    if (name === undefined) {
      top.text += cdata ?? decode(text ?? '')
    } else if (closing) {
      if (open.length === 1 || top.name !== name) throw unreadable()
      open.pop()
    } else {
      const element: XmlElement = { name, text: '', children: [] }
      top.children.push(element)
      if (!empty) open.push(element)
      if (open.length > MAX_DEPTH) throw unreadable()
    }
  }
  const [only] = root.children
  if (!only || root.children.length > 1 || open.length > 1 || root.text.trim()) throw unreadable()
  return only
}

export function childText(element: XmlElement, name: string): string | undefined {
  return element.children.find((child) => child.name === name)?.text
}
