import { closeBlock, type Block } from '@openprim/blocks'
import type { BlockDocument } from '../document/block-document'
import { isSafeAddress } from '../document/shown'
import type { EditorBlock } from '../types'
import { removeScripts } from './safe'

/* Text from word processors and other sites. What they say about colors, fonts and sizes goes, the structure stays. */

const isBlank = (text: string | null) => !/\S/.test(text ?? '')
const LINE = new Set('a abbr b bdi bdo br cite code del dfn em font i img ins kbd mark q s samp small span strike strong sub sup time u var wbr'.split(' '))
/** Whether a node is a part of a line, with everything in it. */
export const isLine = (node: Node): boolean => node.nodeType === Node.TEXT_NODE || (node instanceof Element && LINE.has(node.localName) && [...node.childNodes].every(isLine))

/** What an element may keep to itself. */
const ATTRIBUTES = new Set(['alt', 'cite', 'colspan', 'controls', 'datetime', 'dir', 'height', 'href', 'lang', 'poster', 'reversed', 'rowspan', 'scope', 'src', 'start', 'title', 'width'])
const ADDRESSES = new Set(['cite', 'href', 'poster', 'src'])
const NAMES: Readonly<Record<string, string>> = { b: 'strong', i: 'em', strike: 's' }

/** The HTML of a line without the space and the line breaks around it. */
export function trimmedLine(html: string): string {
  let line = html.replace(/[\t\n\r ]+/g, ' ').trim()
  while (line.endsWith('<br>')) line = line.slice(0, -'<br>'.length).trimEnd()
  return line
}

function rename(element: Element, name: string): HTMLElement {
  const renamed = element.ownerDocument.createElement(name)
  for (const { name: attribute, value } of element.attributes) renamed.setAttribute(attribute, value)
  renamed.append(...element.childNodes)
  element.replaceWith(renamed)
  return renamed
}

function removeInvisibleParts(page: DocumentFragment) {
  removeScripts(page)
  page.querySelectorAll('style, title').forEach((element) => element.remove())
  for (const element of page.querySelectorAll('*')) if (element.localName === 'o:p' && isBlank(element.textContent)) element.remove()
  // Google Docs wraps the whole text in a <b> that is not bold.
  page.querySelectorAll('b[id^="docs-internal-guid"]').forEach((wrapper) => wrapper.replaceWith(...wrapper.childNodes))
  page.querySelectorAll('.Apple-converted-space').forEach((space) => space.replaceWith(' '))
  page.querySelectorAll('img.emoji, img.wp-smiley').forEach((emoji) => emoji.replaceWith(emoji.getAttribute('alt') ?? ''))
}

const wordListLevel = (paragraph: Element): number => Number(/mso-list:\s*l\d+\s+level(\d+)/i.exec(paragraph.getAttribute('style') ?? '')?.[1] ?? 0)

/** Word writes a list as loose paragraphs, with the bullet or number typed into each of them. */
function joinWordLists(page: DocumentFragment) {
  let open: { level: number; list: HTMLElement }[] = []
  for (const paragraph of page.querySelectorAll('p')) {
    const level = wordListLevel(paragraph)
    if (!level) continue
    const marker = [...paragraph.querySelectorAll('span')].find((span) => /mso-list:\s*ignore/i.test(span.getAttribute('style') ?? ''))
    const label = (marker?.textContent ?? '').trim()
    marker?.remove()
    const name = /^\(?(?:\d+|[a-z]{1,5})[.)]/i.test(label) ? 'ol' : 'ul'

    if (paragraph.previousElementSibling !== open[0]?.list) open = []
    while (open.length > 0 && open.at(-1)!.level > level) open.pop()
    if (open.at(-1)?.level === level && open.at(-1)!.list.localName !== name) open.pop()
    if (open.at(-1)?.level !== level) {
      const list = page.ownerDocument.createElement(name)
      const start = Number(label.match(/\d+/g)?.at(-1) ?? 1)
      if (name === 'ol' && start > 1) list.setAttribute('start', String(start))
      const item = open.at(-1)?.list.lastElementChild
      if (item) item.append(list)
      else paragraph.before(list)
      open.push({ level, list })
    }
    const item = page.ownerDocument.createElement('li')
    item.append(...paragraph.childNodes)
    open.at(-1)!.list.append(item)
    paragraph.remove()
  }
}

/** Bold and italic that only a style says, as in Google Docs. */
function nameStyles(page: DocumentFragment) {
  for (const span of page.querySelectorAll<HTMLElement>('span[style]')) {
    const { fontWeight, fontStyle, textDecoration, verticalAlign } = span.style
    const names = [
      /^(?:bold|[6-9]00)/.test(fontWeight) && 'strong',
      fontStyle === 'italic' && 'em',
      textDecoration.includes('line-through') && 's',
      (verticalAlign === 'sub' && 'sub') || (verticalAlign === 'super' && 'sup'),
    ].filter((name) => name !== false)
    for (const name of names) {
      const around = page.ownerDocument.createElement(name)
      around.append(...span.childNodes)
      span.append(around)
    }
  }
}

function removeLooks(page: DocumentFragment) {
  for (const element of page.querySelectorAll('*')) {
    const isNewTab = element.localName === 'a' && element.getAttribute('target') === '_blank'
    for (const { name, value } of [...element.attributes]) {
      if (!ATTRIBUTES.has(name) || (ADDRESSES.has(name) && !isSafeAddress(value))) element.removeAttribute(name)
    }
    if (isNewTab) {
      element.setAttribute('target', '_blank')
      element.setAttribute('rel', 'noopener')
    }
    const name = NAMES[element.localName]
    if (name) rename(element, name)
  }
  page.querySelectorAll('span:not([lang]):not([dir]), font, u, a:not([href])').forEach((element) => element.replaceWith(...element.childNodes))
  page.normalize()
}

/** The elements of a text from elsewhere, with their structure and without their looks. */
export function readPage(html: string): DocumentFragment {
  // A template is an inert document: nothing in it loads, runs or shows. An element made by `document` would take it out of there.
  const template = document.createElement('template')
  template.innerHTML = html
  const page = template.content
  removeInvisibleParts(page)
  joinWordLists(page)
  nameStyles(page)
  removeLooks(page)
  return page
}

/** The blocks in a text without markers, or `line` when it is only a part of a line. */
export function readForeign(html: string, texts: BlockDocument, isUsable: (block: EditorBlock) => boolean): { readonly line: string } | { readonly blocks: readonly Block[] } {
  const page = readPage(html)

  const { writing } = texts
  const makers = texts.blocks.filter((block) => block !== writing && block.fromElement && isUsable(block))
  const lineOf = (nodes: readonly Node[]): string => {
    const box = page.ownerDocument.createElement('div')
    box.append(...nodes.map((node) => node.cloneNode(true)))
    return trimmedLine(box.innerHTML)
  }
  const asText = (nodes: readonly Node[]): Block[] => {
    const line = lineOf(nodes)
    if (!writing || isBlank(line.replace(/&nbsp;|<br>/g, ''))) return []
    return [closeBlock(writing.type, { values: {}, fields: { [writing.type.fields[0]!]: line }, children: [] })]
  }
  const make = (element: Element): Block | null => {
    for (const { type, fromElement } of makers) {
      const content = fromElement!(element, read)
      if (content) return closeBlock(type, content)
    }
    return null
  }
  function read(parent: ParentNode): Block[] {
    const blocks: Block[] = []
    let line: Node[] = []
    const end = () => {
      blocks.push(...asText(line))
      line = []
    }
    for (const node of [...parent.childNodes]) {
      const made = node instanceof Element && !(LINE.has(node.localName) && node.localName !== 'img') ? make(node) : null
      if (made) {
        end()
        blocks.push(made)
      } else if (isLine(node)) line.push(node)
      else if (node instanceof Element) {
        end()
        blocks.push(...([...node.childNodes].every(isLine) ? asText([...node.childNodes]) : read(node)))
      }
    }
    end()
    return blocks
  }

  const parts = [...page.childNodes].filter((node) => !isBlank(node.textContent) || node instanceof Element)
  if (parts.length > 0 && parts.every(isLine) && !page.querySelector('img')) return { line: lineOf([...page.childNodes]) }
  return { blocks: read(page) }
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** A cell of a spreadsheet, in quotes when it has a tab, a line break or a quote in it. */
const CELL = /(?:"([^"]*(?:""[^"]*)*)"|([^\t\n]*))(\t|\n|$)/gy

/** Words with tabs between them as a `table`. `null` when the lines have no columns, and when a tab only stands before each of them. */
export function readTabs(text: string, leastRows = 2): string | null {
  const code = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  if (!code.includes('\t')) return null
  const rows: string[][] = [[]]
  for (const [, quoted, plain, end] of code.matchAll(CELL)) {
    rows.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain ?? '')
    if (end === '\n') rows.push([])
    // Nothing comes behind the last cell, but an expression that can be empty matches there once more.
    if (end === '') break
  }
  const { length } = rows[0]!
  if (rows.length < leastRows || length < 2 || rows.some((row) => row.length !== length) || rows.every(([first]) => isBlank(first!))) return null
  return `<table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escape(cell).replaceAll('\n', '<br>')}</td>`).join('')}</tr>`).join('')}</table>`
}

/** Words without any HTML. An empty line starts a new paragraph. */
export function readWords(text: string, texts: BlockDocument): { readonly line: string } | { readonly blocks: readonly Block[] } {
  const { writing } = texts
  const parts = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((part) => escape(part.trim()).replaceAll('\n', '<br>')).filter(Boolean)
  if (parts.length < 2 || !writing) return { line: parts.join('<br><br>') }
  return { blocks: parts.map((part) => closeBlock(writing.type, { values: {}, fields: { [writing.type.fields[0]!]: part }, children: [] })) }
}
