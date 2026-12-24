// Recover the `anchor()` / `anchor-size()` declarations a browser without anchor positioning
// dropped while parsing a stylesheet (for example Astryx's `min-width: anchor-size(width)`, which
// makes a Selector list as wide as its trigger). The CSS object model no longer holds them, so the
// source text is read: a <style> element's text, or a same-origin <link> fetched once.
//
// Only single-class rules are kept (StyleX emits `.x1abc:not(#\#)…{…}`, where `:not(#\#)` only
// raises specificity), and only outside conditional at-rules: a rule under @media, @supports or
// a pseudo-class state cannot be re-applied unconditionally.

export interface AnchorDeclaration {
  readonly property: string
  readonly value: string
}

const ANCHOR_FUNCTION = /(?<![\w-])anchor(?:-size)?\(/i
const SINGLE_CLASS_SELECTOR = /^\.((?:[\w-]|\\.)+)((?::not\(#\\#\))*)$/

function unescapeIdent(ident: string): string {
  return ident.replace(/\\(.)/g, '$1')
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index] as string
    if (quote) {
      if (char === '\\') {
        current += char + (text[index + 1] ?? '')
        index++
        continue
      }
      if (char === quote) quote = null
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      depth++
    } else if (char === ')') {
      depth = Math.max(0, depth - 1)
    } else if (char === separator && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.map(part => part.trim()).filter(Boolean)
}

/** Class name -> anchor-dependent declarations, in source order. */
export function collectAnchorDeclarations(css: string, into: Map<string, AnchorDeclaration[]> = new Map()): Map<string, AnchorDeclaration[]> {
  if (!ANCHOR_FUNCTION.test(css)) return into
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const stack: string[] = []
  let segmentStart = 0
  let quote: string | null = null
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === '\\') index++
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    } else if (char === '{') {
      stack.push(text.slice(segmentStart, index).trim())
      segmentStart = index + 1
    } else if (char === '}') {
      const prelude = stack.pop() ?? ''
      const body = text.slice(segmentStart, index)
      segmentStart = index + 1
      const unconditional = stack.every(outer => /^@layer\b/i.test(outer))
      if (unconditional && !prelude.startsWith('@') && ANCHOR_FUNCTION.test(body)) {
        const declarations = splitTopLevel(body, ';')
          .map(declaration => {
            const colon = declaration.indexOf(':')
            return colon < 0 ? null : { property: declaration.slice(0, colon).trim().toLowerCase(), value: declaration.slice(colon + 1).trim() }
          })
          .filter((declaration): declaration is AnchorDeclaration => declaration !== null && ANCHOR_FUNCTION.test(declaration.value) && !/!important$/i.test(declaration.value))
        for (const selector of splitTopLevel(prelude, ',')) {
          const match = SINGLE_CLASS_SELECTOR.exec(selector)
          if (!match || declarations.length === 0) continue
          const name = unescapeIdent(match[1] as string)
          into.set(name, [...(into.get(name) ?? []), ...declarations])
        }
      }
    } else if (char === ';' && stack.length === 0) {
      segmentStart = index + 1
    }
  }
  return into
}

/**
 * Reads every stylesheet of a document once (per stylesheet owner) and keeps a merged class map.
 * Cross-origin sheets are skipped: their text is not readable without CORS.
 */
export class AnchorDeclarationIndex {
  readonly #seen = new WeakSet<object>()
  readonly #declarations = new Map<string, AnchorDeclaration[]>()
  readonly #pending = new Set<Promise<void>>()

  readonly #doc: Document

  constructor(doc: Document) {
    this.#doc = doc
  }

  /** Declarations for the classes of an element, in class order. */
  declarationsFor(element: Element): AnchorDeclaration[] {
    const found: AnchorDeclaration[] = []
    for (const name of Array.from(element.classList)) {
      const declarations = this.#declarations.get(name)
      if (declarations) found.push(...declarations)
    }
    return found
  }

  /** Index any stylesheet not seen yet. Resolves when fetched sheets are parsed. */
  refresh(): Promise<void> {
    const view = this.#doc.defaultView
    for (const sheet of Array.from(this.#doc.styleSheets)) {
      const owner = sheet.ownerNode ?? sheet
      if (this.#seen.has(owner)) continue
      this.#seen.add(owner)
      if (view && owner instanceof view.HTMLStyleElement) {
        collectAnchorDeclarations(owner.textContent ?? '', this.#declarations)
        continue
      }
      const href = sheet.href
      if (!href || !view || typeof view.fetch !== 'function') continue
      let url: URL
      try {
        url = new URL(href, this.#doc.baseURI)
      } catch {
        continue
      }
      if (url.origin !== view.location.origin) continue
      const task = view
        .fetch(url.href, { credentials: 'same-origin' })
        .then(response => (response.ok ? response.text() : ''))
        .then(css => {
          collectAnchorDeclarations(css, this.#declarations)
        })
        // A stylesheet that cannot be re-read only loses its anchor-size() values; positions
        // still work. Nothing to report to the page.
        .catch(() => undefined)
        .finally(() => this.#pending.delete(task))
      this.#pending.add(task)
    }
    return Promise.all(Array.from(this.#pending)).then(() => undefined)
  }
}
