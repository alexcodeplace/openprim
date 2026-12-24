import { closeBlock, openBlock, writeBlocks, type Attributes, type Block } from '@openprim/blocks'
import type { Transaction } from '@tiptap/pm/state'
import type { BlockDocument } from '../document/block-document'
import { closedBlock } from '../document/closed'
import { CLOSED } from '../document/names'
import { parse } from '../document/parse'
import type { EditorBlock } from '../types'
import { chosenBlocks, selectBlocks } from './block-selection'
import { accepts } from './commands'
import { isLine } from './foreign'

/* HTML that is in no block becomes blocks when somebody asks for it. What no block can hold stays as it is. */

const loose = (html: string): Block => ({ name: null, attributes: {}, parts: [html], children: [] })

function htmlOf(nodes: readonly Node[]): string {
  const box = parse('<div></div>').firstElementChild!
  box.append(...nodes.map((node) => node.cloneNode(true)))
  return box.innerHTML
}

/** A browser adds the end of a tag where it is missing. Then the start and the end can stand in two pieces of the text. */
const isComplete = (html: string): boolean => {
  const ends = (code: string) => (code.match(/<\/(?!tbody\b)[a-z][\w-]*/gi) ?? []).map((tag) => tag.toLowerCase()).sort().join()
  return ends(html) === ends(htmlOf([...parse(html).childNodes]))
}

/** Whether every word and every attribute of an element is in the block that was made of it. */
function keepsAll(element: Element, block: Block): boolean {
  const [before, after] = [parse(element.outerHTML), parse(writeBlocks([block]))]
  const words = (page: DocumentFragment) => (page.textContent ?? '').replace(/\s+/g, '')
  const attributes = (page: DocumentFragment) => [...page.querySelectorAll('*')].flatMap((one) => [...one.attributes].map(({ name, value }) => `${name}=${value}`))
  const kept = new Set(attributes(after))
  return words(before) === words(after) && attributes(before).every((one) => kept.has(one))
}

/** How texts were aligned before there were blocks. */
function takeAlignment(element: Element): Attributes {
  const textAlign = /^\s*text-align\s*:\s*(left|center|right)\s*;?\s*$/i.exec(element.getAttribute('style') ?? '')?.[1]?.toLowerCase()
  if (!textAlign) return {}
  element.removeAttribute('style')
  element.classList.add(`has-text-align-${textAlign}`)
  return { style: { typography: { textAlign } } }
}

function open({ type }: EditorBlock, html: string, attributes: Attributes = {}): Block | null {
  const content = openBlock(type, { name: type.name, attributes, parts: [`\n${html}\n`], children: [] })
  return content && closeBlock(type, content)
}

function blocksIn(parent: ParentNode, texts: BlockDocument, writing: EditorBlock): Block[] {
  const blocks: Block[] = []
  let line: Node[] = []
  const end = () => {
    // Every line of a text without tags is a line of its own.
    const html = htmlOf(line).trim().replace(/(?:<br>)? ?\n[\t ]*|<!--[\s\S]*?-->|<(?:"[^"]*"|[^">])*>/g, (found) => (found.includes('\n') && /^(?:<br>)?\s*$/.test(found) ? '<br>' : found))
    if (/\S/.test(html.replace(/&nbsp;|<br>/g, ''))) blocks.push(closeBlock(writing.type, { values: {}, fields: { [writing.type.fields[0]!]: html }, children: [] }))
    line = []
  }

  const make = (source: Element): Block | null => {
    const element = source.cloneNode(true) as Element
    const isText = element.localName === 'p'
    for (const block of texts.blocks) {
      if (block === writing ? !isText : !block.fromElement) continue
      let isWhole = true
      const content = block === writing ? null : block.fromElement!(element, (inner) => {
        const inside = blocksIn(inner, texts, writing)
        if (inside.some(({ name }) => name === null)) isWhole = false
        return inside
      })
      if (block !== writing && !content) continue
      const copy = element.cloneNode(true) as Element
      const aligned = block.type.supports.includes('textAlign') ? takeAlignment(copy) : {}
      const opened = open(block, copy.outerHTML, { ...content?.values, ...aligned })
      if (opened) return opened
      const made = content && isWhole ? closeBlock(block.type, content) : null
      if (made && keepsAll(element, made)) return made
    }
    return null
  }

  for (const node of [...parent.childNodes]) {
    if (node instanceof Text) {
      // An empty line starts a new paragraph.
      node.data.split(/\n[\t ]*\n\s*/).forEach((words, index) => {
        if (index > 0) end()
        line.push(node.ownerDocument.createTextNode(words))
      })
    } else if (isLine(node)) line.push(node)
    else {
      end()
      const isPlainBox = node instanceof Element && node.localName === 'div' && node.attributes.length === 0
      if (isPlainBox) blocks.push(...blocksIn(node, texts, writing))
      else blocks.push((node instanceof Element ? make(node) : null) ?? loose(htmlOf([node])))
    }
  }
  end()
  return blocks
}

/** A text with blocks in it: the words before a block, the block, and the words behind it. */
function takenApart({ attributes, parts, children }: Block, writing: EditorBlock): Block[] | null {
  const blocks: Block[] = []
  let [settings, next] = [attributes, 0]
  for (const part of parts) {
    if (part === null) {
      blocks.push(children[next]!)
      next += 1
      continue
    }
    const html = part.trim()
    const whole = `${/<p[\s>]/i.test(html) ? '' : '<p>'}${html}${/<\/p>/i.test(html) ? '' : '</p>'}`
    if (whole === '<p></p>') continue
    const text = open(writing, whole, settings)
    if (!text) return null
    blocks.push(text)
    settings = {}
  }
  return blocks
}

function blocksOf(block: Block, texts: BlockDocument): Block[] | null {
  const { writing } = texts
  if (!writing) return null
  if (block.name === writing.type.name && block.children.length > 0) return takenApart(block, writing)
  const html = block.parts.join('')
  // A block that nobody here knows is more than its HTML.
  if (block.name !== null && (!texts.find(block.name) || block.children.length > 0)) return null
  // Markers that lead nowhere would come between those of the new blocks.
  if (/<!--\s*\/?wp:/.test(html) || !isComplete(html)) return null
  return blocksIn(parse(html), texts, writing)
}

/** Turns the selected closed frame into the blocks for what is in it. */
export function openClosed(tr: Transaction, texts: BlockDocument): boolean {
  const { parent, from, to, start, end, nodes: [node, second] } = chosenBlocks(tr.selection)
  if (!node || second || node.type.name !== CLOSED) return false
  const blocks = blocksOf(closedBlock(node), texts)
  if (!blocks?.some(({ name }) => name !== null)) return false
  const nodes = texts.nodesFrom(blocks, tr.doc.type.schema)
  if (!accepts(parent, from, to, nodes)) return false
  tr.replaceWith(start, end, nodes)
  selectBlocks(tr, start, start + nodes.reduce((size, one) => size + one.nodeSize, 0))
  return true
}
