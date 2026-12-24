import { decodeAttribute } from './escape.js'

export type HtmlAttributes = { readonly [name: string]: string }

export interface HtmlTag {
  readonly kind: 'open' | 'close'
  readonly source: string
  readonly name: string
  readonly attributes: HtmlAttributes
  /** It ends with a slash. */
  readonly slash: boolean
  /** `attributes` does not say all of it: a name stands there twice. */
  readonly lossy: boolean
  /** Where `class` stands in the source, with its value. */
  readonly classAt?: readonly [from: number, to: number]
}

export interface HtmlRest {
  /**
   * 'raw' is text whose meaning depends on what it stands in: a script, a style, a drawing. 'broken' is a tag or
   * comment without an end, with everything after it.
   */
  readonly kind: 'text' | 'raw' | 'comment' | 'broken'
  readonly source: string
}

export type HtmlToken = HtmlTag | HtmlRest

/** Elements without an end tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
])

/** Elements in which a browser reads no tags. */
const RAW_ELEMENTS: ReadonlySet<string> = new Set([
  'iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'script', 'style', 'textarea', 'title', 'xmp',
])

/** Elements of a drawing in which a browser reads HTML again. */
const HOLDS_HTML = {
  svg: new Set(['desc', 'foreignobject', 'title']),
  math: new Set(['mi', 'mn', 'mo', 'ms', 'mtext']),
}

/** Elements of HTML that end the drawing in which they begin. */
const ENDS_DRAWING: ReadonlySet<string> = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var',
])

const WHITE = '\t\n\f\r '

function skipWhite(html: string, at: number): number {
  while (at < html.length && WHITE.includes(html[at]!)) at++
  return at
}

function until(html: string, at: number, stops: string): number {
  while (at < html.length && !stops.includes(html[at]!)) at++
  return at
}

export function isBlank(text: string): boolean {
  return skipWhite(text, 0) === text.length
}

/** Browsers change only the letters A to Z. Other letters can become longer in lower case. */
function lowerCase(name: string): string {
  return name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
}

/** `null` when the markup ends before the tag does. */
function readTag(html: string, tagAt: number, nameAt: number) {
  let at = until(html, nameAt, '\t\n\f\r />')
  const name = lowerCase(html.slice(nameAt, at))
  const attributes = new Map<string, string>()
  let lossy = false
  let classAt: [number, number] | undefined
  for (;;) {
    let slash = false
    while (at < html.length && (html[at] === '/' || WHITE.includes(html[at]!))) slash = html[at++] === '/'
    if (at >= html.length) return null
    if (html[at] === '>') return { end: at + 1, name, attributes: Object.fromEntries(attributes), slash, lossy, classAt }

    const attributeAt = at
    at = until(html, at + 1, '\t\n\f\r />=')
    const attribute = lowerCase(html.slice(attributeAt, at))
    let value = ''
    const equals = skipWhite(html, at)
    if (html[equals] === '=') {
      at = skipWhite(html, equals + 1)
      const quote = html[at]
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, at + 1)
        if (end < 0) return null
        value = html.slice(at + 1, end)
        at = end + 1
      } else {
        const valueAt = at
        at = until(html, at, '\t\n\f\r >')
        value = html.slice(valueAt, at)
      }
    }
    if (attributes.has(attribute)) {
      lossy = true
      continue
    }
    attributes.set(attribute, decodeAttribute(value))
    if (attribute === 'class') classAt = [attributeAt - tagAt, at - tagAt]
  }
}

/** Where a comment ends that starts at `at`, or 0 when it does not. Browsers read "<!x>", "<?x>" and "</ x>" as comments, too. */
function commentEnd(html: string, at: number): number {
  if (!html.startsWith('<!--', at)) return html.indexOf('>', at) + 1
  if (html.startsWith('>', at + 4)) return at + 5
  if (html.startsWith('->', at + 4)) return at + 6
  const end = /--!?>/g
  end.lastIndex = at + 4
  return end.exec(html) ? end.lastIndex : 0
}

function rawEnd(html: string, name: string, at: number): number {
  if (name === 'plaintext') return html.length
  const end = new RegExp(`</${name}[\\t\\n\\f\\r />]`, 'gi')
  end.lastIndex = at
  return end.exec(html)?.index ?? html.length
}

type Language = 'html' | 'svg' | 'math'

interface OpenElement {
  readonly name: string
  readonly language: Language
  readonly holdsHtml: boolean
}

/** The elements around a place in a drawing, from the drawing on. The same tag means something else in HTML, SVG and MathML. */
class Drawing {
  readonly #open: OpenElement[] = []
  readonly #names = new Map<string, number>()

  get isOpen(): boolean {
    return this.#open.length > 0
  }

  /** Whether the next tag belongs to the drawing, and not to HTML in it. */
  get isForeign(): boolean {
    return this.#open.at(-1)?.holdsHtml === false
  }

  /** Whether "<![CDATA[" begins a text here. */
  get hasCdata(): boolean {
    return (this.#open.at(-1)?.language ?? 'html') !== 'html'
  }

  /** The language in which a browser reads this element. */
  enter({ name, attributes, slash }: HtmlTag): Language {
    if (ENDS_DRAWING.has(name) || (name === 'font' && ['color', 'face', 'size'].some((one) => Object.hasOwn(attributes, one)))) this.#endForeign()
    const language = this.#languageOf(name)
    const isEmpty = language === 'html' ? VOID_ELEMENTS.has(name) : slash
    if (isEmpty || (language === 'html' && !this.isOpen)) return language
    const holdsHtml = language === 'html' || HOLDS_HTML[language].has(name)
      || (language === 'math' && name === 'annotation-xml' && /^(?:text\/html|application\/xhtml\+xml)$/i.test(attributes.encoding ?? ''))
    this.#open.push({ name, language, holdsHtml })
    this.#names.set(name, (this.#names.get(name) ?? 0) + 1)
    return language
  }

  leave(name: string): void {
    if (name === 'p' || name === 'br') this.#endForeign()
    if (this.#names.get(name)) while (this.#pop() !== name);
  }

  #languageOf(name: string): Language {
    const around = this.#open.at(-1)
    if (around && !around.holdsHtml && !(around.name === 'annotation-xml' && name === 'svg')) return around.language
    if (around?.language === 'math' && HOLDS_HTML.math.has(around.name) && (name === 'mglyph' || name === 'malignmark')) return 'math'
    return name === 'svg' || name === 'math' ? name : 'html'
  }

  #endForeign(): void {
    while (this.isForeign) this.#pop()
  }

  #pop(): string {
    const { name } = this.#open.pop()!
    this.#names.set(name, this.#names.get(name)! - 1)
    return name
  }
}

/** Splits markup the way a browser does. The sources joined are the markup again. */
export function tokenize(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = []
  const drawing = new Drawing()
  const addText = (from: number, to: number) => {
    if (to > from) tokens.push({ kind: drawing.isOpen ? 'raw' : 'text', source: html.slice(from, to) })
  }

  let done = 0
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    const closes = html[at + 1] === '/'
    const nameAt = closes ? at + 2 : at + 1
    let end: number
    let token: HtmlToken
    if (/^[a-z]$/i.test(html[nameAt] ?? '')) {
      const tag = readTag(html, at, nameAt)
      end = tag?.end ?? 0
      if (tag) {
        const { name, attributes, slash, lossy, classAt } = tag
        token = { kind: closes ? 'close' : 'open', source: html.slice(at, end), name, attributes, slash, lossy, ...(classAt && { classAt }) }
      } else {
        token = { kind: 'broken', source: html.slice(at) }
      }
    } else if (drawing.hasCdata && html.startsWith('<![CDATA[', at)) {
      end = html.indexOf(']]>', at) + 3
      if (end < 3) end = 0
      token = { kind: end > 0 ? 'raw' : 'broken', source: html.slice(at, end || undefined) }
    } else if (closes || html[at + 1] === '!' || html[at + 1] === '?') {
      end = commentEnd(html, at)
      token = end > 0 ? { kind: 'comment', source: html.slice(at, end) } : { kind: 'broken', source: html.slice(at) }
    } else {
      at++
      continue
    }

    addText(done, at)
    tokens.push(token)
    if (end === 0) return tokens
    done = at = end

    if (token.kind !== 'open' && token.kind !== 'close') continue
    const { kind, name } = token
    if (kind === 'close') {
      drawing.leave(name)
    } else if (drawing.enter(token) === 'html' && RAW_ELEMENTS.has(name)) {
      const rawTo = rawEnd(html, name, done)
      if (rawTo > done) tokens.push({ kind: 'raw', source: html.slice(done, rawTo) })
      done = at = rawTo
    }
  }
  addText(done, html.length)
  return tokens
}
