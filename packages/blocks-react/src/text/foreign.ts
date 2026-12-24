import type { Attributes, Block } from '@openprim/blocks'
import { list, listItem } from '@openprim/blocks/text'
import type { EditorBlock } from '../types'
import { make } from './turns'

/* What the blocks for text make of elements from other pages. Looks and unsafe addresses are gone from them already. */

type FromElement = NonNullable<EditorBlock['fromElement']>

const isTag = (element: Element, ...names: readonly string[]): boolean => names.includes(element.localName)
const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The text of an element in which every line may be a paragraph. */
function lineHtml(element: Element): string {
  const lines: string[] = []
  // Not the page: there, a picture would load before anybody has pasted it.
  const { ownerDocument } = element
  let loose = ownerDocument.createElement('div')
  const end = () => {
    const line = loose.innerHTML.replace(/[\t\n\r ]+/g, ' ').trim()
    if (line) lines.push(line)
    loose = ownerDocument.createElement('div')
  }
  for (const node of [...element.childNodes]) {
    if (!(node instanceof Element && isTag(node, 'p', 'div'))) {
      loose.append(node.cloneNode(true))
      continue
    }
    end()
    lines.push(lineHtml(node))
  }
  end()
  return lines.join('<br>')
}

export const fromHeading: FromElement = (element) => (
  /^h[1-6]$/.test(element.localName) ? { values: { level: Number(element.localName[1]) }, fields: { content: lineHtml(element) }, children: [] } : null
)

function itemsOf(element: Element): Block[] {
  const items: { text: string; lists: Block[] }[] = []
  for (const child of element.children) {
    // Some programs put the inner list beside the item that it belongs to.
    if (isTag(child, 'ul', 'ol')) {
      const last = items.at(-1) ?? { text: '', lists: [] }
      if (items.length === 0) items.push(last)
      last.lists.push(listOf(child))
      continue
    }
    const text = child.cloneNode(true) as Element
    const lists = [...text.children].filter((inner) => isTag(inner, 'ul', 'ol'))
    for (const inner of lists) inner.remove()
    items.push({ text: lineHtml(text), lists: lists.map(listOf) })
  }
  return items.map(({ text, lists }) => make(listItem, { content: text }, lists))
}

function valuesOf(element: Element): Attributes {
  if (!isTag(element, 'ol')) return {}
  const start = Number.parseInt(element.getAttribute('start') ?? '', 10)
  return { ordered: true, ...(!Number.isNaN(start) && start !== 1 && { start }), ...(element.hasAttribute('reversed') && { reversed: true }) }
}

const listOf = (element: Element): Block => make(list, {}, itemsOf(element), valuesOf(element))

export const fromList: FromElement = (element) => {
  const children = isTag(element, 'ul', 'ol') ? itemsOf(element) : []
  return children.length > 0 ? { values: valuesOf(element), fields: {}, children } : null
}

export const fromQuote: FromElement = (element, read) => {
  if (!isTag(element, 'blockquote')) return null
  const body = element.cloneNode(true) as Element
  const said = [...body.children].find((child) => isTag(child, 'cite', 'footer'))
  said?.remove()
  return { values: {}, fields: { citation: said ? lineHtml(said) : '' }, children: read(body) }
}

/** The words in a `pre`, with their line breaks. */
function codeOf(element: Element): string {
  const body = element.cloneNode(true) as Element
  for (const lineBreak of body.querySelectorAll('br')) lineBreak.replaceWith('\n')
  return escapeText((body.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, ''))
}

/** Words with formats in them are a text that keeps its spaces, and not code. */
const isText = (element: Element): boolean => !element.querySelector('code') && [...element.children].some((child) => !isTag(child, 'br', 'span'))

export const fromCode: FromElement = (element) => (
  isTag(element, 'pre') && !isText(element) ? { values: {}, fields: { content: codeOf(element) }, children: [] } : null
)

export const fromPreformatted: FromElement = (element) => (
  isTag(element, 'pre') && isText(element) ? { values: {}, fields: { content: element.innerHTML.replace(/\r\n?|\n/g, '<br>') }, children: [] } : null
)

export const fromDetails: FromElement = (element, read) => {
  if (!isTag(element, 'details')) return null
  const body = element.cloneNode(true) as Element
  const summary = [...body.children].find((child) => isTag(child, 'summary'))
  summary?.remove()
  return { values: {}, fields: { summary: summary ? lineHtml(summary) : '' }, children: read(body) }
}
