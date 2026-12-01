/**
 * `@openprim/util/template` — `{{key}}` interpolation for message templates.
 *
 * Templates are trusted host strings; substituted values are untrusted data. Use {@link render}
 * for plain-text output and {@link renderHtml} for HTML output.
 */

import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterTypes, type Token } from 'parse5'
import { TOKEN, value } from './template/slots.js'

export { render } from './template/text.js'

const UNSAFE_CONTEXT = 'UNSAFE_HTML_TEMPLATE_CONTEXT'
const SPECIAL_ELEMENTS = new Set([
  'iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'script',
  'style', 'template', 'textarea', 'title', 'xmp',
])

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export class HtmlTemplateContextError extends Error {
  override readonly name = 'HtmlTemplateContextError'
  readonly code = UNSAFE_CONTEXT

  constructor(readonly offset: number) {
    super(`HTML template slot at offset ${offset} requires ordinary HTML text`)
  }
}

export function isHtmlTemplateContextError(error: unknown): error is HtmlTemplateContextError {
  return typeof error === 'object' && error !== null &&
    'name' in error && error.name === 'HtmlTemplateContextError' &&
    'message' in error && typeof error.message === 'string' &&
    'code' in error && error.code === UNSAFE_CONTEXT &&
    'offset' in error && typeof error.offset === 'number' &&
    Number.isInteger(error.offset) && error.offset >= 0
}

/** Escapes `& < > " '` for HTML text. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]!)
}

function textLocations(tpl: string, tree: DefaultTreeAdapterTypes.ParentNode): Token.Location[] {
  const pending = [...tree.childNodes]
  const locations: Token.Location[] = []
  while (pending.length > 0) {
    const node = pending.pop()!
    if (defaultTreeAdapter.isTextNode(node)) {
      const location = node.sourceCodeLocation
      // HTML recovery can merge text across intervening tags or comments. A span
      // containing a '<' cannot prove that every slot it covers was parsed as text.
      if (location && !tpl.slice(location.startOffset, location.endOffset).includes('<')) locations.push(location)
    } else if (defaultTreeAdapter.isElementNode(node) && node.namespaceURI === html.NS.HTML &&
      !SPECIAL_ELEMENTS.has(node.tagName)) {
      for (const child of node.childNodes) pending.push(child)
    }
  }
  return locations.sort((a, b) => a.startOffset - b.startOffset)
}

function requireTextSlots(tpl: string, slots: RegExpMatchArray[], tree: DefaultTreeAdapterTypes.ParentNode): void {
  const locations = textLocations(tpl, tree)
  let span = 0
  for (const slot of slots) {
    const start = slot.index!
    while (locations[span] && locations[span]!.endOffset <= start) span++
    const location = locations[span]
    if (!location || start < location.startOffset || start + slot[0].length > location.endOffset) {
      throw new HtmlTemplateContextError(start)
    }
  }
}

/**
 * Escapes `{{key}}` values in ordinary HTML text and preserves the trusted template markup.
 * Throws `HtmlTemplateContextError` for a slot outside a verified HTML text span.
 */
export function renderHtml(tpl: string, data: Record<string, string>): string {
  const slots = [...tpl.matchAll(TOKEN)]
  if (slots.length === 0) return tpl

  // Mail clients can parse either a document or a body fragment, with scripting enabled or disabled.
  for (const scriptingEnabled of [true, false]) {
    const options = { sourceCodeLocationInfo: true, scriptingEnabled }
    const body = defaultTreeAdapter.createElement('body', html.NS.HTML, [])
    requireTextSlots(tpl, slots, parseFragment(body, tpl, options))
    requireTextSlots(tpl, slots, parse(tpl, options))
  }
  return tpl.replace(TOKEN, (_match, key: string) => escapeHtml(value(data, key)))
}
