import type { Block } from '@openprim/blocks'
import { Extension, type Editor } from '@tiptap/core'
import { Fragment, type Node as DocumentNode, type Schema, type Slice } from '@tiptap/pm/model'
import { NodeSelection, Plugin, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { dropPoint } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import type { BlockDocument } from '../document/block-document'
import { readInline, writeInline } from '../document/inline'
import { holdsBlocks, isBlock, isChildren, isField, LINE_BREAK } from '../document/names'
import type { BlockEditorHost, EditorBlock, FileKind, HostFile } from '../types'
import { besideAt, dropBeside, putBeside, type Beside } from './beside'
import { chosenBlocks, enterBlock, hasWholeBlocks, selectBlocks } from './block-selection'
import { accepts, freshBlock, hasFixed, hasWords, insertBlocks, rangeWithout, removeBlocks, takes, withChildren } from './commands'
import { chosenLock } from './locks'
import { readForeign, readPage, readTabs, readWords } from './foreign'
import { change } from './history'
import { isMarkdown, markdownToHtml } from './markdown'
import { keepCopied, pastedCode } from './safe'
import { asLine, eraseSelection, fieldKind, lineOf, withText } from './writing'

export interface ClipboardHelp {
  isUsable(block: EditorBlock): boolean
  host(): BlockEditorHost
  upload?(file: File, signal: AbortSignal): Promise<HostFile>
  /** Ends with the text that is open now. */
  signal(): AbortSignal
  /** An address became this block. */
  onAddress(node: DocumentNode): void
  onUpload(state: 'started' | 'failed' | 'added', nodes: readonly DocumentNode[]): void
  /** Dragged blocks did not go where somebody dropped them. */
  onStuck(selection: Selection): void
  /** Whole blocks went to the clipboard with the keys of the browser. */
  onCopy(nodes: readonly DocumentNode[], isCut: boolean): void
}

export const MARKER = /<!--\s*wp:/
/** Around a part of a line, so that tags the editor only keeps survive a copy. */
const LINE = 'data-blocks-line'

const words = (node: DocumentNode) => node.textBetween(0, node.content.size, '\n\n', (leaf) => (leaf.type.name === LINE_BREAK ? '\n' : ''))

/** What goes to the clipboard: whole blocks with their markers, or a part of a line. With only a cursor, it is the block around it. */
export function copied({ selection, doc }: EditorState, texts: BlockDocument): { html: string; text: string } | null {
  const { $from, $to } = selection
  const depth = $from.sharedDepth($to.pos)
  const isWhole = selection.empty || hasWholeBlocks(selection)
  if (isWhole || holdsBlocks($from.node(depth))) {
    const nodes = isWhole ? chosenBlocks(selection).nodes : doc.slice($from.pos, $to.pos).content.content
    if (nodes.length === 0) return null
    return { html: texts.codeOf(nodes), text: nodes.map(words).join('\n\n') }
  }
  if (!$from.sameParent($to) || !$from.parent.inlineContent) return null
  const part = $from.parent.cut($from.parentOffset, $to.parentOffset)
  return { html: `<span ${LINE}>${writeInline(part)}</span>`, text: words(part) }
}

type Pasted = { readonly line: string } | { readonly nodes: readonly DocumentNode[] }

const START = '<!--StartFragment-->'

/** What was copied, without the page that browsers write around it. A spreadsheet says that its table starts before the part that was copied. */
export function copiedHtml(data: DataTransfer): string {
  const html = data.getData('text/html')
  const [start, end] = [html.indexOf(START), html.lastIndexOf('<!--EndFragment-->')]
  const part = start >= 0 && end > start ? html.slice(start + START.length, end) : html.replace(/^\s*(?:<meta[^>]*>)+/i, '')
  return /^\s*<(?:col|colgroup|thead|tbody|tr|td|th)\b/i.test(part) ? `<table>${part}</table>` : part
}

function pasted(data: DataTransfer, texts: BlockDocument, schema: Schema, help: ClipboardHelp, takesBlocks: boolean): Pasted | null {
  const html = copiedHtml(data)
  const text = data.getData('text/plain')
  const code = MARKER.test(html) ? html : MARKER.test(text) ? text : null
  if (code !== null) return { nodes: texts.nodesOf(pastedCode(code).trim(), schema) }
  if (html.includes(LINE)) {
    const template = document.createElement('template')
    template.innerHTML = pastedCode(html)
    const line = template.content.querySelector(`[${LINE}]`)
    if (line) return { line: line.innerHTML }
  }
  if (!html && !text) return null
  const tabs = !html && takesBlocks ? readTabs(text) : null
  const table = tabs === null ? null : readForeign(tabs, texts, help.isUsable)
  // Without a block for tables, every cell would be a paragraph.
  if (table && 'blocks' in table && table.blocks.length === 1 && table.blocks[0]!.name !== texts.writing?.type.name) return { nodes: texts.nodesFrom(table.blocks, schema) }
  const read: { readonly line: string } | { readonly blocks: readonly Block[] } = html || isMarkdown(text)
    ? readForeign(html || markdownToHtml(text), texts, help.isUsable)
    : readWords(text, texts)
  return 'line' in read ? read : { nodes: texts.nodesFrom(read.blocks, schema) }
}

const sizeOf = (nodes: readonly DocumentNode[]) => nodes.reduce((size, node) => size + node.nodeSize, 0)

const isLine = (texts: BlockDocument, node: DocumentNode) => node.firstChild !== null && isField(node.firstChild) && lineOf(texts, node) !== null

/** Goes to the end of the last pasted line. A list or a picture is selected instead. */
function goBehind(tr: Transaction, texts: BlockDocument, start: number, nodes: readonly DocumentNode[]): void {
  const last = nodes.at(-1)!
  const position = start + sizeOf(nodes.slice(0, -1))
  if (isLine(texts, last)) enterBlock(tr, position, 'end')
  else selectBlocks(tr, position, position + last.nodeSize)
}

/**
 * Puts blocks where the cursor is. In a line with words, the first pasted line joins what stands before the cursor, and
 * the last one what stands behind it. What is no line stands between the two halves.
 */
export function pasteBlocks(tr: Transaction, texts: BlockDocument, pasted: readonly DocumentNode[]): boolean {
  if (pasted.length === 0) return false
  const isWhole = hasWholeBlocks(tr.selection)
  if (!isWhole) eraseSelection(tr, texts)
  const { $from } = tr.selection
  const { parent, from, to, start, end, nodes: chosen } = chosenBlocks(tr.selection)
  const isInLine = !isWhole && $from.parent.inlineContent
  const block = isInLine && isField($from.parent) ? $from.node(-1) : null
  const known = block && texts.of(block)
  const kind = known && fieldKind($from, texts)

  if (isInLine && !kind?.splits) {
    // A name, a caption or a cell takes only the words.
    const lines = pasted.map((node) => lineOf(texts, node) ?? Fragment.from(words(node) ? tr.doc.type.schema.text(words(node)) : []))
    const lineBreak = tr.doc.type.schema.nodes[LINE_BREAK]!
    tr.replaceWith($from.pos, $from.pos, lines.flatMap((line, index) => [...(index > 0 ? [lineBreak.create()] : []), ...line.content]))
    return true
  }

  // In a list every pasted line is an item.
  const items = known?.type.parents ? pasted.map((node) => asLine(tr, texts, known.type.name, node)) : []
  const fitting = items.length > 0 && items.every((item) => item !== null) ? items : pasted
  // Items that come to a place without a list bring one along. The words of a single one can go into the line.
  const one = fitting[0]!
  const home = texts.of(one)?.type.parents?.[0]
  const isWords = fitting.length === 1 && block !== null && $from.parent.content.size > 0 && lineOf(texts, one) !== null
  const box = home !== undefined && !isWords && !takes(parent, one.type) && fitting.every(({ type }) => type === one.type) ? freshBlock(texts, tr, home) : null
  const nodes = box ? [withChildren(box, fitting)] : fitting
  if (block && $from.parent.content.size > 0) {
    const field = $from.parent
    const [before, after] = [field.content.cut(0, $from.parentOffset), field.content.cut($from.parentOffset)]
    const first = lineOf(texts, nodes[0]!)
    if (nodes.length === 1 && first) {
      tr.replaceWith($from.pos, $from.pos, first)
      return true
    }
    const last = nodes.length > 1 ? lineOf(texts, nodes.at(-1)!) : null
    const joinsFirst = first !== null && before.size > 0
    const joinsLast = last !== null && after.size > 0
    const middle = nodes.slice(joinsFirst ? 1 : 0, joinsLast ? -1 : undefined)
    const name = known!.type.parents ? known!.type.name : texts.writing!.type.name
    const lastNode = nodes.at(-1)!
    const tail = joinsLast
      ? isLine(texts, lastNode) ? lastNode : freshBlock(texts, tr, name)
      : after.size > 0 ? freshBlock(texts, tr, name) : null
    const children = block.children.find(isChildren)?.children ?? []
    const head = before.size > 0 ? withText(block, joinsFirst ? before.append(first) : before) : null
    const rest = tail && withText(tail, joinsLast ? last.append(after) : after)
    const result = [
      ...(head ? [children.length > 0 && rest ? withChildren(head, []) : head] : []),
      ...middle,
      ...(rest ? [children.length > 0 ? withChildren(rest, children) : rest] : []),
    ]
    if (accepts(parent, from, to, result)) {
      tr.replaceWith(start, start + block.nodeSize, result)
      const behind = start + sizeOf(result.slice(0, -1))
      if (joinsLast) tr.setSelection(TextSelection.create(tr.doc, behind + 2 + last.size))
      else goBehind(tr, texts, start, rest ? result.slice(0, -1) : result)
      return true
    }
  }

  // An empty item can have a list in it, and that one stays.
  const isBare = block !== null && !hasWords(block) && !block.children.some((part) => isChildren(part) && part.childCount > 0)
  if (((isWhole && !hasFixed(texts, chosen)) || isBare) && accepts(parent, from, to, nodes)) {
    tr.replaceWith(start, end, nodes)
    goBehind(tr, texts, start, nodes)
    return true
  }
  const place = insertBlocks(tr, texts, nodes)
  if (place === null) return false
  goBehind(tr, texts, place, nodes)
  return true
}

const ADDRESS = /^(?:https?:\/\/|mailto:)\S+$/i

/** Puts a part of a line into the line, or into a new one. */
function pasteLine(tr: Transaction, texts: BlockDocument, line: string): boolean {
  const { schema } = tr.doc.type
  const { $from, $to } = tr.selection
  if ($from.parent.inlineContent && $from.sameParent($to)) {
    tr.replaceWith($from.pos, $to.pos, readInline(line, schema))
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map($to.pos)))
    return true
  }
  const { writing } = texts
  const block = writing && texts.create(writing.type.name, { fields: { [writing.type.fields[0]!]: line } }, schema)
  return block ? pasteBlocks(tr, texts, [block]) : false
}

/** Asks the blocks about the address in the line with the cursor, and puts the one that takes it in the place of the line. */
function askAbout(editor: Editor, texts: BlockDocument, address: string, help: ClipboardHelp): void {
  const makers = texts.blocks.filter((block) => block.fromAddress && help.isUsable(block))
  const { start, nodes: [line] } = chosenBlocks(editor.state.selection)
  if (!line || line.textContent !== address || makers.length === 0) return
  const signal = help.signal()
  let position = start
  const follow = ({ transaction }: { transaction: Transaction }) => { position = transaction.mapping.map(position) }
  const ask = async (): Promise<DocumentNode | null> => {
    for (const { type, fromAddress } of makers) {
      const content = await fromAddress!(address, { host: help.host(), signal })
      const node = content && texts.create(type.name, content, editor.schema)
      if (node) return node
    }
    return null
  }
  editor.on('transaction', follow)
  void ask().catch(() => null).then((node) => {
    editor.off('transaction', follow)
    // Somebody can have changed the line by now.
    if (!node || signal.aborted || editor.isDestroyed || !editor.state.doc.nodeAt(position)?.eq(line)) return
    const isDone = change(editor, (tr) => {
      const { parent, from, to, start: here } = chosenBlocks(tr.selection)
      const $line = tr.doc.resolve(position)
      const index = $line.index()
      if (!accepts($line.parent, index, index + 1, [node])) return false
      const isInLine = here === position && to === from + 1 && parent === $line.parent
      tr.replaceWith(position, position + line.nodeSize, node)
      if (isInLine) selectBlocks(tr, position, position + node.nodeSize)
      return true
    })
    if (isDone) help.onAddress(node)
  })
}

function paste(editor: Editor, texts: BlockDocument, data: DataTransfer, help: ClipboardHelp, beside: Beside | null = null): void {
  const { state } = editor
  const { $from, $to, empty } = state.selection
  const text = data.getData('text/plain')
  const kind = fieldKind($from, texts)
  const field = $from.parent.inlineContent && $from.sameParent($to) ? $from.parent : null
  if (field && (kind?.lines || kind?.plain)) {
    const words = text || (readPage(copiedHtml(data)).textContent ?? '')
    if (words) change(editor, (tr) => tr.insertText(kind.lines ? words.replace(/\r\n?/g, '\n') : words.replace(/\s+/g, ' ')))
    return
  }
  // An address on selected words makes a link of them.
  const link = state.schema.marks.link!
  if (field?.type.allowsMarkType(link) && !empty && ADDRESS.test(text.trim())) {
    change(editor, (tr) => tr.addMark($from.pos, $to.pos, link.create({ tag: 'a', attributes: { href: text.trim() } })))
    return
  }
  // An address alone can become what it leads to, such as a video. In a line it is a link.
  if (ADDRESS.test(text.trim()) && !data.getData('text/html')) {
    const code = `<a href="${text.trim().replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">${text.trim().replaceAll('&', '&amp;')}</a>`
    const isAlone = field?.content.size === 0 && kind?.splits
    const read = readForeign(isAlone ? `<p>${code}</p>` : code, texts, help.isUsable)
    if ('line' in read || read.blocks.length > 0) {
      change(editor, (tr) => ('blocks' in read ? pasteBlocks(tr, texts, texts.nodesFrom(read.blocks, state.schema)) : pasteLine(tr, texts, read.line)))
      if (isAlone) askAbout(editor, texts, text.trim(), help)
      return
    }
  }
  const files = [...data.files]
  if (files.length > 0 && !data.getData('text/html') && addFiles(editor, texts, files, help, beside)) return
  const found = pasted(data, texts, state.schema, help, !field || kind?.splits === true)
  if (found) change(editor, (tr) => ('nodes' in found ? pasteBlocks(tr, texts, found.nodes) : pasteLine(tr, texts, found.line)))
}

const kindOf = ({ type }: File): FileKind => (/^(image|audio|video)\//.exec(type)?.[1] as FileKind | undefined) ?? 'file'

/** Uploads files and puts their blocks where the cursor was, or beside a block. `false` when no block takes any of them. */
function addFiles(editor: Editor, texts: BlockDocument, files: readonly File[], help: ClipboardHelp, beside: Beside | null): boolean {
  const { upload } = help
  const makers = texts.blocks.filter((block) => block.fromFile && help.isUsable(block))
  if (!upload || makers.length === 0) return false
  const signal = help.signal()
  let position = editor.state.selection.to
  let target = beside
  let isAway = false
  const follow = ({ transaction }: { transaction: Transaction }) => {
    position = transaction.mapping.map(position)
    const { pos, deletedAfter } = transaction.mapping.mapResult(target?.position ?? 0)
    target = target && !deletedAfter ? { ...target, position: pos } : null
    if (transaction.docChanged || transaction.selectionSet) isAway = true
  }
  editor.on('transaction', follow)
  help.onUpload('started', [])
  void Promise.allSettled(files.map(async (file) => {
    const done = await upload(file, signal)
    for (const { type, fromFile } of makers) {
      const content = fromFile!(done, kindOf(file))
      const node = content && texts.create(type.name, content, editor.schema)
      if (node) return node
    }
    throw new Error('No block takes this file')
  })).then((results) => {
    editor.off('transaction', follow)
    if (editor.isDestroyed) return
    const nodes = signal.aborted ? [] : results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    if (nodes.length > 0) {
      const isAdded = change(editor, (tr) => {
        const before = tr.selection.getBookmark()
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(position, tr.doc.content.size)), -1))
        const place = (target && putBeside(tr, texts, target, nodes)) ?? insertBlocks(tr, texts, nodes)
        // Somebody who works elsewhere by now stays there.
        if (isAway || !editor.view.hasFocus()) tr.setSelection(before.map(tr.mapping).resolve(tr.doc))
        else if (place !== null) selectBlocks(tr, place, place + nodes.reduce((size, node) => size + node.nodeSize, 0))
        return place !== null
      })
      if (isAdded) help.onUpload('added', nodes)
    }
    if (nodes.length < files.length) help.onUpload('failed', [])
  })
  return true
}

/** Moves the selected blocks to another place, or copies them there. */
export function dropBlocks(tr: Transaction, texts: BlockDocument, target: number, isCopy: boolean): boolean {
  const { start, end, nodes } = chosenBlocks(tr.selection)
  if (hasFixed(texts, nodes) || (!isCopy && ((target >= start && target <= end) || chosenLock(tr.selection).move))) return false
  const { parent, index } = ((at) => ({ parent: at.parent, index: at.index() }))(tr.doc.resolve(target))
  if (!holdsBlocks(parent) || !accepts(parent, index, index, nodes)) return false
  const old = rangeWithout(texts, tr.doc, start, end)
  const before = tr.steps.length
  tr.insert(target, nodes)
  let place = target
  // What the blocks leave empty goes, but never the place they go to.
  if (!isCopy) {
    const range = target > old.from && target < old.to ? { from: start, to: end } : old
    const added = tr.mapping.slice(before)
    tr.delete(added.map(range.from, 1), added.map(range.to, -1))
    place = tr.mapping.slice(before + 1).map(target)
  }
  selectBlocks(tr, place, place + (end - start))
  return true
}

export const clipboard = (texts: BlockDocument, help: ClipboardHelp) => Extension.create({
  name: 'blockClipboard',

  addProseMirrorPlugins() {
    const { editor } = this
    let dragged: EditorView['dragging'] = null
    const take = (event: ClipboardEvent, isCut: boolean): boolean => {
      const content = copied(editor.state, texts)
      if (!content || !event.clipboardData) return false
      event.preventDefault()
      event.clipboardData.clearData()
      event.clipboardData.setData('text/html', keepCopied(content.html))
      event.clipboardData.setData('text/plain', content.text)
      const { selection } = editor.state
      const isWhole = selection.empty || hasWholeBlocks(selection)
      const { nodes } = chosenBlocks(selection)
      const isGone = isCut && editor.isEditable && change(editor, (tr) => {
        if (isWhole) return removeBlocks(tr, texts)
        eraseSelection(tr, texts)
        return true
      })
      // What stays was still copied.
      if (isWhole) help.onCopy(nodes, isGone)
      return true
    }
    return [new Plugin({
      props: {
        handleDOMEvents: {
          copy: (_, event) => take(event, false),
          cut: (_, event) => take(event, true),
          drop(view) {
            // Some versions of ProseMirror forget it before they call `handleDrop`.
            dragged = view.dragging
            return false
          },
          paste(_, event) {
            if (!editor.isEditable || !event.clipboardData) return false
            // ProseMirror would read HTML that says which nodes it is, with any code in them. So it never gets what is not taken here.
            event.preventDefault()
            paste(editor, texts, event.clipboardData, help)
            return true
          },
        },
        handleDrop(view, event, slice: Slice, isMoved) {
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (!at) return false
          if (dragged) {
            // The browser can drag a block that is not selected.
            const { node } = dragged as { readonly node?: NodeSelection }
            // A part of a line goes the usual way.
            if (node ? !isBlock(node.node) : !hasWholeBlocks(view.state.selection)) return false
            const target = dropPoint(view.state.doc, at.pos, slice)
            const beside = besideAt(view, event, texts)
            event.preventDefault()
            const selection = node ? NodeSelection.create(view.state.doc, node.from) : view.state.selection
            const isDone = change(editor, (tr) => {
              tr.setSelection(selection)
              // What cannot stand beside a block, such as an item of a list, goes between the lines.
              if (beside && dropBeside(tr, texts, beside, !isMoved)) return true
              return target !== null && dropBlocks(tr, texts, target, !isMoved)
            })
            if (!isDone) help.onStuck(selection)
            return true
          }
          if (!event.dataTransfer) return false
          const beside = besideAt(view, event, texts)
          view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(at.pos))))
          event.preventDefault()
          paste(editor, texts, event.dataTransfer, help, beside)
          return true
        },
      },
    })]
  },
})
