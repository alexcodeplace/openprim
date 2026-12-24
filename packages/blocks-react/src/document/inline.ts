import { Fragment, type Mark, type Node as DocumentNode, type Schema } from '@tiptap/pm/model'
import { markNameOf, tagOf } from './formats'
import { LINE_BREAK, PIECE } from './names'

export interface FieldKind {
  readonly lines?: boolean
  readonly plain?: boolean
  readonly noLinks?: boolean
}

const attributesOf = (element: Element): Record<string, string> => Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value]))

/** The nodes for inline HTML. Nothing in it loads or runs. */
export function readInline(html: string, schema: Schema, { lines = false, plain = false, noLinks = false }: FieldKind = {}): DocumentNode[] {
  // The content of a template belongs to a document of its own that never does anything.
  const template = document.createElement('template')
  template.innerHTML = html
  const found: DocumentNode[] = []
  const addText = (text: string, marks: readonly Mark[]) => {
    const read = lines ? text.replace(/\r\n?/g, '\n') : text.replace(/[\t\n\f\r ]+/g, ' ')
    if (read) found.push(schema.text(read, marks))
  }
  const addPiece = (code: string, marks: readonly Mark[]) => found.push(schema.nodes[PIECE]!.create({ code }, null, marks))

  const readAll = (parent: Node, marks: readonly Mark[]) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) addText(child.nodeValue ?? '', marks)
      else if (child.nodeType === Node.COMMENT_NODE) addPiece(`<!--${child.nodeValue ?? ''}-->`, marks)
      else if (child instanceof Element || child.nodeType === Node.ELEMENT_NODE) readElement(child as Element, marks)
    }
  }
  const readElement = (element: Element, marks: readonly Mark[]) => {
    const tag = element.localName
    if (tag === 'br' && element.attributes.length === 0) {
      if (lines) addText('\n', marks)
      else found.push(schema.nodes[LINE_BREAK]!.create(null, null, marks))
      return
    }
    const name = markNameOf(tag)
    // A tag around nothing, such as an anchor, would get lost as a mark. A footnote only works as a whole.
    if (!name || !element.hasChildNodes() || element.hasAttribute('data-fn')) return addPiece(element.outerHTML, marks)
    if (noLinks && name === 'link') return readAll(element, marks)
    const mark = schema.marks[name]!.create({ tag, attributes: attributesOf(element) })
    readAll(element, mark.addToSet(marks))
  }

  if (plain) addText(template.content.textContent ?? '', [])
  else readAll(template.content, [])
  // Neighbours with the same marks become one text.
  const joined: DocumentNode[] = []
  Fragment.fromArray(found).forEach((node) => joined.push(node))
  return joined
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;')
const escapeValue = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\u00a0/g, '&nbsp;')

function openTag(mark: Mark): string {
  const { tag, attributes } = tagOf(mark)
  return `<${tag}${Object.entries(attributes).map(([name, value]) => ` ${name}="${escapeValue(value)}"`).join('')}>`
}

function writeNodes(nodes: readonly DocumentNode[], around: readonly Mark[]): string {
  let html = ''
  for (let at = 0; at < nodes.length;) {
    const node = nodes[at]!
    // The tag that reaches furthest goes outside, so that a link around bold words stays one link.
    let outer: Mark | undefined
    let end = at
    for (const mark of node.marks) {
      if (mark.isInSet(around)) continue
      let to = at + 1
      while (to < nodes.length && mark.isInSet(nodes[to]!.marks)) to += 1
      if (to > end) [outer, end] = [mark, to]
    }
    if (outer) {
      html += `${openTag(outer)}${writeNodes(nodes.slice(at, end), [...around, outer])}</${tagOf(outer).tag}>`
      at = end
      continue
    }
    if (node.isText) html += escapeText(node.text ?? '')
    else html += node.type.name === PIECE ? String(node.attrs.code) : '<br>'
    at += 1
  }
  return html
}

/** The inline HTML of a node that holds text. */
export function writeInline(parent: DocumentNode | Fragment): string {
  const nodes: DocumentNode[] = []
  parent.forEach((node) => nodes.push(node))
  return writeNodes(nodes, [])
}
