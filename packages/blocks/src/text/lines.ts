import { element, isBlank, tokenize, type HtmlNode } from '../html/index.js'

/** Elements that make a line of their own. */
const LINE_ELEMENTS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul',
])

const hasLines = (nodes: readonly HtmlNode[]): boolean => (
  nodes.some((node) => node.kind === 'place' || (node.kind === 'element' && (LINE_ELEMENTS.has(node.name) || hasLines(node.nodes))))
)

/** By hand, because a pattern for the end begins again at every space of a long gap. */
function trim(text: string): string {
  let from = 0
  let to = text.length
  while (from < to && isBlank(text[from]!)) from++
  while (to > from && isBlank(text[to - 1]!)) to--
  return text.slice(from, to)
}

/**
 * The lines of a text in which somebody put paragraphs and loose words next to each other. `null` when there is more
 * than that. An attribute of a line stays, on a `span` around it. With `keepsBoxes`, what is more than a line, such as a
 * table, stays as it is. It starts and ends its line itself, so there is no other line break around it.
 */
export function linesOf(nodes: readonly HtmlNode[], keepsBoxes = false): string[] | null {
  const lines: string[] = []
  let loose = ''
  let isBehindBox = false
  const add = (line: string, isBox = false) => {
    if (lines.length > 0 && (isBox || isBehindBox)) lines[lines.length - 1] += line
    else lines.push(line)
    isBehindBox = isBox
  }
  const end = () => {
    if (!isBlank(loose)) add(trim(loose))
    loose = ''
  }
  for (const node of nodes) {
    if (node.kind === 'place') return null
    if (node.kind !== 'element') {
      loose += node.source
      continue
    }
    if (node.outer === null) return null
    const isLine = node.name === 'p' || node.name === 'div'
    if (hasLines(node.nodes) || (LINE_ELEMENTS.has(node.name) && !isLine)) {
      if (!keepsBoxes) return null
      end()
      add(node.outer, true)
    } else if (isLine) {
      end()
      const inner = node.inner ?? ''
      add(Object.keys(node.attributes).length > 0 ? element('span', node.attributes, inner) : inner)
    } else loose += node.outer
  }
  end()
  return lines
}

/** Line breaks as `<br>`, for a text in which the characters would not show. */
export function withBreaks(html: string): string {
  return tokenize(html).map((token) => (token.kind === 'text' ? token.source.replace(/\r\n?|\n/g, '<br>') : token.source)).join('')
}
