import { closeBlock, openBlock, readBlocks, writeBlocks, type Attributes, type Block, type BlockContent } from '@openprim/blocks'
import { Fragment, type Node as DocumentNode, type NodeType, type Schema } from '@tiptap/pm/model'
import type { BlockNodeTools, EditorBlock } from '../types'
import { closedBlock, keepBlock } from './closed'
import { readInline, writeInline } from './inline'
import { childrenNodeName, CLOSED, fieldNodeName, isChildren, nodeName } from './names'
import { same } from './same'
import { writingBlock } from './schema'

/** Where a node came from. */
interface Origin {
  readonly block: Block
  /** Missing for a block that no type opened. */
  readonly content?: BlockContent
  readonly node: DocumentNode
  /** Only for a block at the top: the text that stood before it, and the block before that. */
  place?: { readonly gap: string; readonly before: string | undefined }
  /** The text behind the last block. */
  end?: string
}

/** How deep blocks open in each other. A browser cannot draw thousands of them, and then the whole text would not open. */
const DEPTH = 100

/** Between two blocks that did not stand side by side before. */
const GAP = '\n\n'
const loose = (text: string): Block => ({ name: null, attributes: {}, parts: [text], children: [] })
const isBlank = (text: string): boolean => !/\S/.test(text)

/**
 * The way from the saved content to the document and back. It remembers what every node was made from: a node that is
 * still the same gives back the block it came from, to the letter.
 */
export class BlockDocument {
  readonly writing: EditorBlock | undefined
  private readonly byName: ReadonlyMap<string, EditorBlock>
  private readonly byNode: ReadonlyMap<string, EditorBlock>
  private count = 0
  private depth = 0
  private readonly origins = new Map<string, Origin>()
  /** Whole texts, with the document that each of them became. After undo a document is one of them again. */
  private readonly texts: { readonly content: string; readonly document: DocumentNode }[] = []
  /** A node never changes, so its block never does either. */
  private readonly written = new WeakMap<DocumentNode, Block>()

  constructor(readonly blocks: readonly EditorBlock[]) {
    this.byName = new Map(blocks.map((block) => [block.type.name, block]))
    this.byNode = new Map(blocks.map((block) => [nodeName(block.type.name), block]))
    this.writing = writingBlock(blocks)
  }

  /** What the editor knows about a block, by the name of the block. */
  find(name: string | null): EditorBlock | undefined {
    return name === null ? undefined : this.byName.get(name)
  }

  /** The name of the block that a node stands for. `null` for HTML that is in no block. */
  nameOf(node: DocumentNode): string | null {
    if (node.type.name === CLOSED) return closedBlock(node).name
    return this.byNode.get(node.type.name)?.type.name ?? null
  }

  /** The values of a block, with those that the content leaves out because everybody knows them. */
  valuesOf(node: DocumentNode): Attributes {
    return { ...this.of(node)?.type.defaults, ...(node.attrs.values as Attributes | undefined) }
  }

  /** What the editor knows about the block of a node. Nothing when it stands there closed. */
  of(node: DocumentNode): EditorBlock | undefined {
    return this.byNode.get(node.type.name)
  }

  read(content: string, schema: Schema): DocumentNode {
    const nodes: DocumentNode[] = []
    let gap = ''
    let last: Origin | undefined
    let before: string | undefined
    for (const block of readBlocks(content)) {
      const text = block.name === null ? writeBlocks([block]) : ''
      if (block.name === null && isBlank(text)) {
        gap += text
        continue
      }
      const node = this.toNode(block, schema, schema.topNodeType)
      const key = node.attrs.origin as string
      last = this.origins.get(key)!
      last.place = { gap, before }
      before = key
      gap = ''
      nodes.push(node)
    }
    if (last) last.end = gap
    const document = nodes.length > 0 ? schema.topNodeType.create(null, nodes) : schema.topNodeType.createAndFill()!
    this.texts.push({ content, document })
    return document
  }

  write(document: DocumentNode): string {
    // The newest first: an empty text and one line break become the same document.
    for (let at = this.texts.length - 1; at >= 0; at -= 1) {
      const { content, document: known } = this.texts[at]!
      if (known.eq(document)) return content
    }
    if (this.isEmpty(document)) return ''
    const blocks: Block[] = []
    let before: string | undefined
    document.forEach((node, _, index) => {
      const key = node.attrs.origin as string | null
      const place = key === null ? undefined : this.origins.get(key)?.place
      const gap = place && place.before === before ? place.gap : index > 0 ? GAP : ''
      if (gap) blocks.push(loose(gap))
      blocks.push(this.toBlock(node))
      // A new block has no key, and must not look like the start of the text to the next one.
      before = key ?? ''
    })
    const end = before ? this.origins.get(before)?.end : undefined
    if (end) blocks.push(loose(end))
    return writeBlocks(blocks)
  }

  /** Nothing but the empty line that is there to write in. */
  isEmpty(document: DocumentNode): boolean {
    const only = document.firstChild
    return document.childCount === 0 || (document.childCount === 1 && only !== null && this.isEmptyLine(only))
  }

  /** An empty block to write in, without any setting. */
  isEmptyLine(node: DocumentNode): boolean {
    return this.writing !== undefined
      && node.type.name === nodeName(this.writing.type.name)
      && node.textContent === ''
      && (node.firstChild?.childCount ?? 0) === 0
      && Object.keys(node.attrs.values as Attributes).length === 0
  }

  /** The node for a block. It stands there closed when no type opens it, when it may not stand in `holder`, or too deep in others. */
  toNode(block: Block, schema: Schema, holder?: NodeType): DocumentNode {
    this.count += 1
    const key = String(this.count)
    const known = this.find(block.name)
    const fits = known && this.depth < DEPTH && (!holder || holder.contentMatch.matchType(schema.nodes[nodeName(known.type.name)]!) !== null)
    const content = fits ? openBlock(known.type, block) : null
    this.depth += 1
    const node = known && content ? this.build(known, content, schema, key) : null
    this.depth -= 1
    if (content && node) {
      this.origins.set(key, { block, content, node })
      return node
    }
    const closed = schema.nodes[CLOSED]!.create({ block: keepBlock(block), origin: key })
    this.origins.set(key, { block, node: closed })
    return closed
  }

  /** A new block. `null` when there is no such block here, or something in it may not stand there. */
  create(name: string, content: Partial<BlockContent>, schema: Schema): DocumentNode | null {
    const known = this.find(name)
    return known ? this.build(known, { values: {}, fields: {}, children: [], ...content }, schema, null) : null
  }

  private build(known: EditorBlock, content: BlockContent, schema: Schema, origin: string | null): DocumentNode | null {
    const { type, fields = {}, node: own } = known
    const nodeType = schema.nodes[nodeName(type.name)]!
    const parts: DocumentNode[] = []
    if (own) {
      parts.push(...own.toContent(content, this.tools(schema)))
    } else {
      const field = (name: string) => schema.nodes[fieldNodeName(type.name, name)]!.create(null, readInline(content.fields[name] ?? '', schema, fields[name]))
      parts.push(...type.fields.filter((name) => !fields[name]?.last).map(field))
      if (type.children) {
        const holder = schema.nodes[childrenNodeName(type.name)]!
        parts.push(holder.create(null, content.children.map((child) => this.toNode(child, schema, holder))))
      } else if (content.children.length > 0) return null
      parts.push(...type.fields.filter((name) => fields[name]?.last).map(field))
    }
    const inside = Fragment.fromArray(parts)
    return nodeType.validContent(inside) ? nodeType.create({ values: content.values, origin }, inside) : null
  }

  private tools(schema: Schema): BlockNodeTools {
    return { schema, readInline: (html) => readInline(html, schema), writeInline }
  }

  /** What stands in a block now. A field that nobody changed has the text it was read with. */
  contentOf(node: DocumentNode): BlockContent {
    const known = this.of(node)
    if (!known) return { values: {}, fields: {}, children: [] }
    if (known.node) return known.node.fromNode(node, this.tools(node.type.schema))
    const origin = this.origins.get(node.attrs.origin as string)
    const fields: Record<string, string> = {}
    const children: Block[] = []
    node.forEach((part, _, index) => {
      if (isChildren(part)) {
        part.forEach((child) => children.push(this.toBlock(child)))
        return
      }
      const name = known.type.fields.find((field) => fieldNodeName(known.type.name, field) === part.type.name)!
      const before = origin?.node.type === node.type ? origin.node.maybeChild(index) : null
      fields[name] = before?.eq(part) && origin?.content ? origin.content.fields[name] ?? '' : writeInline(part)
    })
    return { values: node.attrs.values as Attributes, fields, children }
  }

  toBlock(node: DocumentNode): Block {
    const done = this.written.get(node)
    if (done) return done
    const block = this.close(node)
    this.written.set(node, block)
    return block
  }

  private close(node: DocumentNode): Block {
    if (node.type.name === CLOSED) return closedBlock(node)
    const origin = this.origins.get(node.attrs.origin as string)
    if (origin?.node.eq(node)) return origin.block
    const { type } = this.of(node)!
    const content = this.contentOf(node)
    const from = origin?.block.name === type.name ? origin : undefined
    // Only what stands in it is another: its own markers and its own markup stay.
    const count = content.children.length
    if (from?.content && count === from.block.children.length && count === from.content.children.length && same(content.values, from.content.values) && same(content.fields, from.content.fields)) {
      return { ...from.block, children: content.children }
    }
    return closeBlock(type, content, from?.block)
  }

  /** The content of some blocks, as it goes to the clipboard and to the code view. */
  codeOf(nodes: readonly DocumentNode[]): string {
    return writeBlocks(nodes.flatMap((node, index) => (index > 0 ? [loose(GAP), this.toBlock(node)] : [this.toBlock(node)])))
  }

  /** The blocks in a content, without the empty text between them. */
  nodesOf(content: string, schema: Schema, holder?: NodeType): DocumentNode[] {
    return this.nodesFrom(readBlocks(content), schema, holder)
  }

  nodesFrom(blocks: readonly Block[], schema: Schema, holder?: NodeType): DocumentNode[] {
    return blocks.filter((block) => block.name !== null || !isBlank(writeBlocks([block]))).map((block) => this.toNode(block, schema, holder))
  }
}
