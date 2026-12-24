import { Node, type Extensions, type NodeViewRenderer } from '@tiptap/core'
import type { EditorBlock } from '../types'
import { keepBlock } from './closed'
import { shownAttributes } from './shown'
import { formatMarks, MARKS_IN_LINK } from './formats'
import { BLOCK_GROUP, childrenNodeName, CLOSED, fieldNodeName, GUEST_GROUP, LINE_BREAK, nodeName, PIECE } from './names'

/** Draws a block in the page. Without one, a block is a plain box. */
export interface BlockViews {
  readonly block?: (block: EditorBlock) => NodeViewRenderer
  readonly closed?: NodeViewRenderer
}

/** The block people write in. */
export function writingBlock(blocks: readonly EditorBlock[]): EditorBlock | undefined {
  return blocks.find(({ type }) => type.name === 'core/paragraph')
    ?? blocks.find(({ type, fields, node }) => !node && !type.children && !type.parents && type.fields.length === 1 && fields?.[type.fields[0]!]?.splits)
}

const kept = (value: unknown) => ({ default: value, rendered: false })
const blockAttributes = () => ({ values: kept({}), origin: kept(null) })

/** What may stand in a block, as ProseMirror writes it. A block that nobody opens may stand anywhere. */
function childrenOf({ type }: EditorBlock, blocks: readonly EditorBlock[], writing: string | undefined): string {
  const allowed = new Set<string>()
  if (type.children === 'any') {
    // The first one is what fills a place that must not stay empty.
    if (writing) allowed.add(nodeName(writing))
    allowed.add(BLOCK_GROUP)
    for (const { type: other } of blocks) if (other.parents?.includes(type.name)) allowed.add(nodeName(other.name))
    // WordPress takes an item without its list, too. A text can have one, but only somebody who turns an item into this block puts one here (`takes`).
    if (blocks.some(({ type: other }) => other.parents)) allowed.add(GUEST_GROUP)
  } else {
    for (const { type: other } of blocks) if (type.children?.includes(other.name)) allowed.add(nodeName(other.name))
    allowed.add(CLOSED)
  }
  return `(${[...allowed].join(' | ')})*`
}

function blockNodes(block: EditorBlock, blocks: readonly EditorBlock[], writing: string | undefined, views: BlockViews): Extensions {
  const { type, fields = {}, node } = block
  const name = nodeName(type.name)
  const group = type.parents ? GUEST_GROUP : BLOCK_GROUP
  if (node) {
    const [first, ...others] = node.nodes
    return [
      first.extend({
        name,
        group,
        addAttributes() {
          return { ...this.parent?.(), ...blockAttributes() }
        },
      }),
      ...others,
    ]
  }

  const ofField = (field: string) => fieldNodeName(type.name, field)
  const content = [
    ...type.fields.filter((field) => !fields[field]?.last).map(ofField),
    ...(type.children ? [childrenNodeName(type.name)] : []),
    ...type.fields.filter((field) => fields[field]?.last).map(ofField),
  ].join(' ')
  const hasContent = content !== ''
  const view = views.block?.(block)
  const isList = /^[uo]l$/.test(block.element?.(type.defaults) ?? '')

  return [
    Node.create({
      name,
      group,
      content,
      atom: !hasContent,
      draggable: !hasContent,
      selectable: true,
      addAttributes: blockAttributes,
      renderHTML: () => (hasContent ? ['div', { 'data-block': type.name }, 0] : ['div', { 'data-block': type.name }]),
      ...(view ? { addNodeView: () => view } : {}),
    }),
    ...type.fields.map((field) => {
      const { title, splits = false, lines = false, plain = false, noLinks = false } = fields[field] ?? {}
      return Node.create({
        name: ofField(field),
        content: plain ? 'text*' : lines ? `(text | ${PIECE})*` : 'inline*',
        marks: plain ? '' : noLinks ? MARKS_IN_LINK : '_',
        selectable: false,
        ...(lines ? { whitespace: 'pre' as const, code: true } : {}),
        // A caption or a name under a quote says what it is. A paragraph does not need to.
        renderHTML: () => ['div', { 'data-field': field, 'data-lines': lines ? '' : undefined, ...(splits ? {} : { role: 'group', 'aria-label': title }) }, 0],
      })
    }),
    ...(type.children
      ? [Node.create({
          name: childrenNodeName(type.name),
          content: childrenOf(block, blocks, writing),
          selectable: false,
          renderHTML: () => ['div', { 'data-children': '', role: isList ? 'list' : undefined }, 0],
        })]
      : []),
  ]
}

const TAG = /^<([a-z][\w-]*)/i

/** What a kept piece of a line shows: a picture as it is, everything else as the name of its tag. */
function shownPiece(code: string): [string, Record<string, string>] {
  const tag = TAG.exec(code)?.[1]?.toLowerCase() ?? '…'
  if (tag === 'img') {
    const template = document.createElement('template')
    template.innerHTML = code
    const picture = template.content.querySelector('img')
    const address = picture?.getAttribute('src') ?? ''
    if (/^(?:https?:|\/(?!\/)|data:image\/(?!svg))/i.test(address)) {
      return ['img', { ...shownAttributes({ style: picture?.getAttribute('style') ?? '' }), src: address, alt: picture?.getAttribute('alt') ?? '', 'data-piece': 'img' }]
    }
  }
  return ['span', { 'data-piece': tag }]
}

/** Every node and mark that the texts of these blocks need. */
export function documentExtensions(blocks: readonly EditorBlock[], views: BlockViews = {}): Extensions {
  const writing = writingBlock(blocks)?.type.name
  return [
    Node.create({
      name: 'doc',
      topNode: true,
      content: writing ? `(${nodeName(writing)} | ${BLOCK_GROUP})+` : `${BLOCK_GROUP}*`,
    }),
    Node.create({ name: 'text', group: 'inline' }),
    Node.create({
      name: LINE_BREAK,
      group: 'inline',
      inline: true,
      selectable: false,
      linebreakReplacement: true,
      renderHTML: () => ['br'],
      renderText: () => '\n',
    }),
    // Something in a line that the editor keeps without knowing it.
    Node.create({
      name: PIECE,
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      draggable: true,
      addAttributes: () => ({ code: kept('') }),
      renderHTML: ({ node }) => shownPiece(String(node.attrs.code)),
      renderText: () => '',
    }),
    Node.create({
      name: CLOSED,
      group: BLOCK_GROUP,
      atom: true,
      draggable: true,
      // Tiptap calls a default that is a function, and takes what it gives.
      addAttributes: () => ({ origin: kept(null), block: kept(() => keepBlock({ name: null, attributes: {}, parts: [''], children: [] })) }),
      renderHTML: () => ['div', { 'data-block': '' }],
      ...(views.closed ? { addNodeView: () => views.closed! } : {}),
    }),
    ...blocks.flatMap((block) => blockNodes(block, blocks, writing, views)),
    ...formatMarks(),
  ]
}
