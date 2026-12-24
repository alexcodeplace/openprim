import { Fragment, type Node as DocumentNode, type ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { BlockDocument } from '../document/block-document'
import { fieldNodeName, isBlock, isChildren, isField, LINE_BREAK } from '../document/names'
import type { EditorBlock, EditorField } from '../types'
import { chosenBlocks, enterBlock, isAcross } from './block-selection'
import { accepts, addLine, asNew, freshBlock, freshLine, hasWords, rangeWithout, withChildren } from './commands'

/* What Enter, Backspace and Delete do. A text stands in a field, and the field in a block, so the usual commands of
   ProseMirror would look for the end of a line in the wrong place. */

interface Place {
  readonly $at: ResolvedPos
  readonly field: DocumentNode
  readonly block: DocumentNode
  /** How deep the block is. */
  readonly depth: number
  readonly known: EditorBlock
  readonly kind: EditorField | undefined
}

/** The field and the block a position is in. `null` in a block with nodes of its own. */
function placeOf($at: ResolvedPos, texts: BlockDocument): Place | null {
  const field = $at.parent
  const block = $at.depth > 0 ? $at.node(-1) : null
  const known = block && isField(field) ? texts.of(block) : undefined
  if (!block || !known) return null
  const name = known.type.fields.find((one) => fieldNodeName(known.type.name, one) === field.type.name)
  return { $at, field, block, depth: $at.depth - 1, known, kind: name === undefined ? undefined : known.fields?.[name] }
}

/** How the field at a position is edited. */
export const fieldKind = ($at: ResolvedPos, texts: BlockDocument): EditorField | undefined => placeOf($at, texts)?.kind

/** The words of a line in another field, as far as that one takes them. */
function fitted(content: Fragment, field: DocumentNode): Fragment {
  const { schema } = field.type
  const lineBreak = schema.nodes[LINE_BREAK]!
  const takesBreaks = field.type.validContent(Fragment.from(lineBreak.create()))
  // Lines of code become lines of text, and the other way round.
  const nodes = content.content.flatMap((node) => {
    if (node.type === lineBreak && !takesBreaks) return [schema.text('\n', node.marks)]
    if (!node.text?.includes('\n') || !takesBreaks) return [node]
    return node.text.split('\n').flatMap((line, index) => [...(index > 0 ? [lineBreak.create(null, null, node.marks)] : []), ...(line ? [schema.text(line, node.marks)] : [])])
  })
  if (field.type.validContent(Fragment.from(nodes))) return Fragment.from(nodes)
  const words = content.textBetween(0, content.size, undefined, ({ type }) => (type === lineBreak ? '\n' : ''))
  return words ? Fragment.from(schema.text(words)) : Fragment.empty
}

export const withText = (block: DocumentNode, content: Fragment): DocumentNode => {
  let isFirst = true
  return block.copy(Fragment.from(block.children.map((part) => {
    if (!isField(part) || !isFirst) return part
    isFirst = false
    return part.copy(fitted(content, part))
  })))
}

/** A group, a column and the like: any blocks can stand in it, and it says nothing itself. */
const isPlainBox = (block: DocumentNode, texts: BlockDocument): boolean => texts.of(block)?.type.children === 'any' && !block.children.some(isField)
const childrenOf = (block: DocumentNode): readonly DocumentNode[] => block.children.find(isChildren)?.children ?? []

/**
 * The block around a line, taken out of the block that holds it. What stood behind it goes into a second one of these.
 * `isBack`: to the place before the box, as Backspace does it.
 */
function leave(tr: Transaction, texts: BlockDocument, { $at, block, depth, known }: Place, isBack = false): boolean {
  if (depth < 3) return false
  const content = $at.parent.content
  const line = texts.writing && freshBlock(texts, tr, texts.writing.type.name)
  const plain = line ? [withText(line, content), ...childrenOf(block)] : []
  // A block that belongs into others, such as a list item, looks for the next such place. Every other one goes one step.
  const last = known.type.parents ? 0 : depth - 3
  for (let at = depth - 3; at >= last; at -= 2) {
    const outer = $at.node(at)
    const index = $at.index(at)
    const moved = [[block], plain].find((nodes) => nodes.length > 0 && accepts(outer, index + 1, index + 1, nodes))
    if (!moved) continue
    const box = $at.node(at + 1)
    const inner = $at.before(at + 1) + 1
    const [start, end] = [$at.before(depth), $at.after(depth)]
    const from = $at.before(at + 1)
    // A list without items is nothing. A quote stays at Enter, and Backspace opens it. A box with a title always stays.
    const isAny = texts.of(box)?.type.children === 'any'
    if (at === depth - 3 && childrenOf(box).length === 1 && !hasWords(box) && (!isAny || (isBack && !isField(box.firstChild!)))) {
      tr.replaceWith(from, from + box.nodeSize, moved)
      enterBlock(tr, from)
      return true
    }
    // A box with words of its own cannot be there twice, so the block goes before it or behind it.
    const around = Array.from({ length: (depth - at - 1) / 2 }, (_, step) => $at.node(at + 1 + step * 2))
    if (around.some((node) => node.children.some(isField))) {
      const isAhead = start - from === depth - at - 1
      // Nobody said it, so without the box nothing is lost.
      if (isBack && isAhead && at === depth - 3 && !hasWords(box) && accepts(outer, index, index + 1, childrenOf(box))) {
        tr.replaceWith(from, from + box.nodeSize, childrenOf(box))
        enterBlock(tr, from)
        return true
      }
      const old = rangeWithout(texts, tr.doc, start, end)
      // Under a title, as in a block that opens, the first line goes before the block, too.
      const target = isBack && (isAhead || !known.type.parents) ? from : from + box.nodeSize
      const before = tr.steps.length
      tr.insert(target, moved)
      const added = tr.mapping.slice(before)
      tr.delete(added.map(old.from, 1), added.map(old.to, -1))
      enterBlock(tr, tr.mapping.slice(before + 1).map(target, 1))
      return true
    }
    const parts = [box.cut(0, start - inner), box.cut(end - inner)]
    const [first, second] = parts.map((part, side) => (childrenOf(part).length > 0 || (isAny && !isBack && side === 0) ? part : null))
    const all = [...(first ? [first] : []), ...moved, ...(second ? [first ? asNew(second) : second] : [])]
    tr.replaceWith(from, from + box.nodeSize, all)
    enterBlock(tr, from + (first?.nodeSize ?? 0))
    return true
  }
  return false
}

/** To the next field, into the first block inside, or to a new line below. */
function goOn(tr: Transaction, texts: BlockDocument, { $at, block, depth }: Place): boolean {
  const next = block.maybeChild($at.index(depth) + 1)
  const after = $at.after()
  if (next && isChildren(next) && next.childCount === 0) {
    const line = freshLine(texts, tr, next)
    if (line) {
      tr.insert(after + 1, line)
      enterBlock(tr, after + 1)
      return true
    }
  } else if (next) {
    const inside = Selection.findFrom(tr.doc.resolve(after), 1)
    if (inside && inside.from < $at.end(depth)) {
      tr.setSelection(inside)
      return true
    }
  }
  return addLine(tr, texts, 'after')
}

/** Enter. */
export function splitLine(tr: Transaction, texts: BlockDocument): boolean {
  if (tr.selection instanceof NodeSelection || !tr.selection.$from.parent.inlineContent) return false
  // What is left of the first and the last block are already two lines.
  if (eraseAcross(tr, texts, false)) return true
  if (!tr.selection.empty) tr.deleteSelection()
  const place = placeOf(tr.selection.$from, texts)
  if (!place) return false
  const { $at, field, block, depth, known, kind } = place
  const isAtEnd = $at.parentOffset === field.content.size
  if (kind?.lines) {
    // The third one at the end leaves, and takes the two empty lines away.
    if (isAtEnd && field.textContent.endsWith('\n\n')) {
      tr.delete($at.pos - 2, $at.pos)
      return goOn(tr, texts, { ...place, $at: tr.doc.resolve($at.pos - 2) })
    }
    tr.insertText('\n')
    return true
  }
  if (!kind?.splits) {
    if ((isAtEnd && !kind?.stays) || kind?.plain) return goOn(tr, texts, place)
    tr.replaceSelectionWith(tr.doc.type.schema.nodes[LINE_BREAK]!.create(), true)
    return true
  }

  const holder = $at.node(depth - 1)
  const index = $at.index(depth - 1)
  const children = childrenOf(block)
  if (field.content.size === 0 && children.length === 0 && depth > 1) {
    const isLast = index === holder.childCount - 1
    if ((known.type.parents || isLast) && leave(tr, texts, place)) return true
  }

  const own = freshBlock(texts, tr, known.type.name)
  const line = (known.type.parents ? null : texts.writing && freshBlock(texts, tr, texts.writing.type.name)) ?? own
  if (!line) return false
  if ($at.parentOffset === 0 && field.content.size > 0) {
    // At the start the words stay the block they are, and an empty line comes before them.
    tr.insert($at.before(depth), line)
    return true
  }
  // Behind a heading comes a paragraph, also with the rest of its words. Both halves of a paragraph look the same.
  const rest = field.content.cut($at.parentOffset)
  const second = isAtEnd ? line : line.type === block.type ? asNew(withText(block, rest)) : withText(line, rest)
  const takesChildren = children.length > 0 && second.type === block.type
  const added = takesChildren ? withChildren(second, children) : second
  if (!accepts(holder, index + 1, index + 1, [added])) return false
  const start = $at.before(depth)
  const first = withText(block, field.content.cut(0, $at.parentOffset))
  const kept = takesChildren ? withChildren(first, []) : first
  tr.replaceWith(start, start + block.nodeSize, [kept, added])
  enterBlock(tr, start + kept.nodeSize)
  return true
}

/** Puts the words of one line behind those of another, and takes the block they came from away. */
function join(tr: Transaction, texts: BlockDocument, into: Place, from: Place, between = ''): boolean {
  const children = childrenOf(from.block)
  const holder = into.block.children.findIndex(isChildren)
  if (children.length > 0 && (into.block.type !== from.block.type || holder < 0)) return false
  const end = into.$at.end()
  const start = from.$at.before(from.depth)
  const old = rangeWithout(texts, tr.doc, start, start + from.block.nodeSize)
  // The later place first, so that the earlier one stays where it is.
  const before = tr.steps.length
  tr.delete(old.from, old.to)
  if (children.length > 0) tr.insert(tr.mapping.slice(before).map(into.$at.after(into.depth)) - 2, children)
  const words = fitted(from.field.content, into.field)
  tr.insert(end, between && words.size > 0 ? Fragment.from(tr.doc.type.schema.text(between)).append(words) : words)
  tr.setSelection(TextSelection.create(tr.doc, end))
  return true
}

const isLine = ({ kind }: Place): boolean => Boolean(kind?.splits || kind?.lines)

/**
 * Takes the marked letters away when they stand in more than one line, and every block between them. What is left of the
 * last line joins what is left of the first one. Without `joins` they stay two, with the cursor in the second.
 */
export function eraseAcross(tr: Transaction, texts: BlockDocument, joins = true): boolean {
  if (!isAcross(tr.selection)) return false
  const { $from, $to } = tr.selection
  const cuts: { readonly from: number; readonly to: number }[] = []
  tr.doc.nodesBetween($from.pos, $to.pos, (node, position) => {
    const end = position + node.nodeSize
    // A part that its block needs only loses its words.
    if (isBlock(node) && !texts.of(node)?.isFixed && position >= $from.pos && end <= $to.pos) {
      cuts.push({ from: position, to: end })
      return false
    }
    if (!node.inlineContent) return true
    const [from, to] = [Math.max(position + 1, $from.pos), Math.min(end - 1, $to.pos)]
    if (from < to) cuts.push({ from, to })
    return false
  })
  const before = tr.steps.length
  // The last ones first, so that the others stay where they are.
  for (const { from, to } of cuts.reverse()) tr.delete(from, to)
  const start = $from.pos
  const end = tr.mapping.slice(before).map($to.pos)
  tr.setSelection(TextSelection.create(tr.doc, joins ? start : end))
  const [into, from] = [placeOf(tr.doc.resolve(start), texts), placeOf(tr.doc.resolve(end), texts)]
  if (joins && into && from && isLine(into) && isLine(from) && into.$at.before(into.depth) !== from.$at.before(from.depth)) join(tr, texts, into, from)
  return true
}

/** Takes away what is selected, before something else comes there. */
export function eraseSelection(tr: Transaction, texts: BlockDocument): void {
  if (!tr.selection.empty && !eraseAcross(tr, texts)) tr.deleteSelection()
}

/** Backspace at the start of a line. */
export function joinBefore(tr: Transaction, texts: BlockDocument): boolean {
  const { $from, empty } = tr.selection
  if (!empty || !(tr.selection instanceof TextSelection) || $from.parentOffset > 0) return false
  const place = placeOf($from, texts)
  if (!place) return false
  const { block, depth, known, kind } = place
  // The name under a quote stays where it is.
  if ($from.index(depth) > 0 || (!kind?.splits && !kind?.lines)) return true
  const start = $from.before(depth)
  const holder = $from.node(depth - 1)
  const isFirst = $from.index(depth - 1) === 0
  const isEmpty = !hasWords(block) && childrenOf(block).length === 0
  if (isEmpty && (!isFirst || (depth === 1 && holder.childCount > 1))) {
    // Nothing in it: it goes, and the cursor to what stands before it.
    tr.delete(start, start + block.nodeSize)
    if (isFirst) enterBlock(tr, start)
    else enterBlock(tr, start - holder.child($from.index(depth - 1) - 1).nodeSize, 'end')
    return true
  }
  if (isFirst) {
    if (depth > 1) {
      if (holder.childCount === 1 && isPlainBox($from.node(depth - 2), texts)) return true
      // The first item of a list in an item goes on where that one ends.
      const isInList = known.type.parents && depth > 4 && !$from.node(depth - 2).children.some(isField)
      const outer = isInList ? placeAt(tr.doc, texts, $from.before(depth - 4), $from.node(depth - 4)) : null
      if (outer?.kind?.splits && childrenOf(block).length === 0 && join(tr, texts, outer, place)) return true
      if (leave(tr, texts, place, true)) return true
      tr.setSelection(NodeSelection.create(tr.doc, $from.before(depth - 2)))
      return true
    }
    // The first line of the text gives up what it is, and becomes a plain one.
    const line = texts.writing && known !== texts.writing && childrenOf(block).length === 0 ? freshBlock(texts, tr, texts.writing.type.name) : null
    if (line) {
      tr.replaceWith(start, start + block.nodeSize, withText(line, place.field.content))
      enterBlock(tr, start)
    }
    return true
  }
  const before = holder.child($from.index(depth - 1) - 1)
  const into = lastLine(tr.doc, texts, start - before.nodeSize, before)
  if (into && join(tr, texts, into, place)) return true
  tr.setSelection(NodeSelection.create(tr.doc, start - before.nodeSize))
  return true
}

/** The first field of a block, at its end. */
function placeAt(document: DocumentNode, texts: BlockDocument, position: number, block: DocumentNode): Place | null {
  const field = block.firstChild
  return field && isField(field) ? placeOf(document.resolve(position + 1 + field.nodeSize - 1), texts) : null
}

/** The last line of a block that somebody would go on writing in: of a paragraph, or of the last item of a list. */
function lastLine(document: DocumentNode, texts: BlockDocument, position: number, block: DocumentNode): Place | null {
  if (texts.of(block)?.type.children === 'any') return null
  const inside = Selection.findFrom(document.resolve(position + block.nodeSize), -1, true)
  if (!inside || inside.from <= position) return null
  const place = placeOf(inside.$from, texts)
  return place?.kind?.splits ? place : null
}

/** A line as another kind of line, such as a paragraph as a list item. */
export function asLine(tr: Transaction, texts: BlockDocument, name: string, block: DocumentNode): DocumentNode | null {
  const made = freshBlock(texts, tr, name)
  const words = lineOf(texts, block)
  return made && words && made.firstChild && isField(made.firstChild) ? withText(made, words) : null
}

/** The block below a list or a quote comes in, at its end. A group and the like are selected instead. */
function pullIn(tr: Transaction, texts: BlockDocument, place: Place): boolean {
  const { $at, block, depth, known } = place
  for (let at = depth - 2; at > 0; at -= 2) {
    const box = $at.node(at)
    if (isPlainBox(box, texts)) {
      tr.setSelection(NodeSelection.create(tr.doc, $at.before(at)))
      return true
    }
    // What stands under a title keeps to itself.
    if (texts.of(box)?.type.children === 'any' && isField(box.firstChild!)) return true
    const next = $at.node(at - 1).maybeChild($at.index(at - 1) + 1)
    if (!next) continue
    if (known.type.parents && next.type === block.type) {
      const from = placeAt(tr.doc, texts, $at.after(at), next)
      return from !== null && join(tr, texts, place, from)
    }
    const holder = box.children.find(isChildren)!
    const allowed = texts.of(box)?.type.children
    const first = Array.isArray(allowed) ? (allowed as readonly string[])[0] : undefined
    const added = accepts(holder, holder.childCount, holder.childCount, [next]) ? next : first === undefined ? null : asLine(tr, texts, first, next)
    if (!added || !accepts(holder, holder.childCount, holder.childCount, [added])) return true
    const after = $at.after(at)
    tr.delete(after, after + next.nodeSize)
    // The children stand before the last fields of the box.
    const behind = box.children.slice(box.children.indexOf(holder) + 1).reduce((size, part) => size + part.nodeSize, 0)
    tr.insert(after - 1 - behind - 1, added)
    return true
  }
  return true
}

/** The words of a block that is one line, such as a paragraph or a heading. A list with one item is one, too. */
export function lineOf(texts: BlockDocument, block: DocumentNode): Fragment | null {
  const known = texts.of(block)
  const [first] = block.children
  if (!known || !first) return null
  if (isField(first)) return known.fields?.[known.type.fields[0]!]?.splits && childrenOf(block).length === 0 ? first.content : null
  return known.type.children !== 'any' && isChildren(first) && first.childCount === 1 ? lineOf(texts, first.firstChild!) : null
}

/** Delete at the end of a line. */
export function joinAfter(tr: Transaction, texts: BlockDocument): boolean {
  const { $from, empty } = tr.selection
  if (!empty || !(tr.selection instanceof TextSelection) || $from.parentOffset < $from.parent.content.size) return false
  const place = placeOf($from, texts)
  if (!place) return false
  if (!place.kind?.splits && !place.kind?.lines) return true
  const { end, parent, to } = chosenBlocks(tr.selection)
  const next = parent.maybeChild(to)
  if (!next) return pullIn(tr, texts, place)
  if (!hasWords(place.block) && childrenOf(place.block).length === 0) {
    const start = $from.before(place.depth)
    tr.delete(start, end)
    enterBlock(tr, start)
    return true
  }
  const inside = Selection.findFrom(tr.doc.resolve(end), 1, true)
  const from = inside && inside.from < end + next.nodeSize && texts.of(next)?.type.children !== 'any' ? placeOf(inside.$from, texts) : null
  // In code, an empty line shows where the other text starts.
  if ((from?.kind?.splits || from?.kind?.lines) && childrenOf(place.block).length === 0 && join(tr, texts, place, from, place.kind.lines ? '\n\n' : '')) return true
  tr.setSelection(NodeSelection.create(tr.doc, end))
  return true
}
