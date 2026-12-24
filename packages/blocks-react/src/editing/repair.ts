import { closeBlock, openBlock, type Block } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { BlockDocument } from '../document/block-document'
import { closedBlock } from '../document/closed'
import { CLOSED } from '../document/names'
import { parse } from '../document/parse'

/* A block of a known kind stands closed when its markup does not fit its settings. */

export const HTML = 'core/html'

const htmlOf = ({ parts }: Block): string => parts.map((part) => part ?? '').join('')

const wordsOf = (block: Block): string => (parse(htmlOf(block)).textContent ?? '').replace(/\s+/g, '')

/** The block of a closed frame, when the editor knows its kind. */
export function brokenBlock(node: DocumentNode, texts: BlockDocument): Block | null {
  const block = node.type.name === CLOSED ? closedBlock(node) : null
  return block && texts.find(block.name) ? block : null
}

/** The block written new from its settings and its words. `null` when it would lose some, or still not open. */
export function repaired(block: Block, texts: BlockDocument): Block | null {
  const known = texts.find(block.name)
  const element = parse(htmlOf(block)).firstElementChild
  if (!known || (!element && block.children.length === 0)) return null
  const { type } = known
  const [field, second] = type.fields
  // The words of a button stand in its link. That one is not part of them, and has the address.
  const isInLink = field !== undefined && known.fields?.[field]?.noLinks === true && Boolean(element?.querySelector('a, button'))
  const content = isInLink ? type.read(block) : element && known.fromElement?.(element, () => [])
  if (isInLink && !content) return null
  // A field behind the children is not all that stands in the element.
  const isOne = field !== undefined && second === undefined && !known.fields?.[field]?.last
  const fields = content?.fields ?? (element && isOne ? { [field]: element.innerHTML.trim() } : {})
  // What a type writes only into the markup does not count in a marker. Nobody cleaned it there.
  const kept = type.write({ values: { ...type.defaults, ...block.attributes }, fields, children: [] }).attributes
  const settings = Object.fromEntries(Object.entries(block.attributes).filter(([name]) => Object.hasOwn(kept, name)))
  const made = closeBlock(type, { values: { ...content?.values, ...settings }, fields, children: type.children ? block.children : [] })
  return made.children.length === block.children.length && wordsOf(made) === wordsOf(block) && openBlock(type, made) ? made : null
}

/** The same markup in a block for HTML. Blocks in it would not stay blocks there. */
export function asHtml(block: Block, texts: BlockDocument): Block | null {
  const html = htmlOf(block).trim()
  if (!texts.find(HTML) || block.name === HTML || block.children.length > 0 || html === '') return null
  return { name: HTML, attributes: {}, parts: [`\n${html}\n`], children: [] }
}
