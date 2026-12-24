import { Slice, type Node as DocumentNode, type ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Selection, TextSelection, type SelectionBookmark, type Transaction } from '@tiptap/pm/state'
import type { Mappable } from '@tiptap/pm/transform'
import { holdsBlocks } from '../document/names'

/** Several whole blocks that stand one after the other in the same place. */
export class BlockSelection extends Selection {
  /** Both between two blocks: where the selection started, and the end that moves. */
  constructor($anchor: ResolvedPos, $head: ResolvedPos) {
    super($anchor, $head)
  }

  static create(document: DocumentNode, anchor: number, head: number): BlockSelection {
    return new BlockSelection(document.resolve(anchor), document.resolve(head))
  }

  /** The selection between two positions, or the nearest other one when no blocks are left between them. */
  static between(document: DocumentNode, anchor: number, head: number): Selection {
    const [$anchor, $head] = [document.resolve(anchor), document.resolve(head)]
    return anchor !== head && $anchor.sameParent($head) && holdsBlocks($anchor.parent) ? new BlockSelection($anchor, $head) : Selection.near($head)
  }

  override map(document: DocumentNode, mapping: Mappable): Selection {
    const forward = this.anchor < this.head
    return BlockSelection.between(document, mapping.map(this.anchor, forward ? 1 : -1), mapping.map(this.head, forward ? -1 : 1))
  }

  override content(): Slice {
    return new Slice(this.$from.parent.content.cut(this.$from.parentOffset, this.$to.parentOffset), 0, 0)
  }

  override eq(other: Selection): boolean {
    return other instanceof BlockSelection && other.anchor === this.anchor && other.head === this.head
  }

  override toJSON(): { type: string; anchor: number; head: number } {
    return { type: 'openprim-blocks', anchor: this.anchor, head: this.head }
  }

  static override fromJSON(document: DocumentNode, json: { anchor: number; head: number }): BlockSelection {
    return BlockSelection.create(document, json.anchor, json.head)
  }

  override getBookmark(): SelectionBookmark {
    return new BlockBookmark(this.anchor, this.head)
  }
}

BlockSelection.prototype.visible = false
Selection.jsonID('openprim-blocks', BlockSelection)

class BlockBookmark implements SelectionBookmark {
  constructor(private readonly anchor: number, private readonly head: number) {}

  map(mapping: Mappable): BlockBookmark {
    return new BlockBookmark(mapping.map(this.anchor), mapping.map(this.head))
  }

  resolve(document: DocumentNode): Selection {
    return BlockSelection.between(document, this.anchor, this.head)
  }
}

/** The blocks that a selection is about, whatever kind it is: the ones it touches, in the place that holds all of them. */
export interface ChosenBlocks {
  readonly parent: DocumentNode
  /** How deep the place is. */
  readonly depth: number
  /** The first one, and the one behind the last, counted in the place. */
  readonly from: number
  readonly to: number
  /** The same as positions in the text. */
  readonly start: number
  readonly end: number
  readonly nodes: readonly DocumentNode[]
}

export function chosenBlocks({ $from, $to }: Pick<Selection, '$from' | '$to'>): ChosenBlocks {
  let depth = $from.sharedDepth($to.pos)
  while (depth > 0 && !holdsBlocks($from.node(depth))) depth -= 1
  const parent = $from.node(depth)
  const from = $from.index(depth)
  const to = Math.max(from, $to.indexAfter(depth))
  return {
    parent,
    depth,
    from,
    to,
    start: $from.posAtIndex(from, depth),
    end: $from.posAtIndex(to, depth),
    nodes: parent.children.slice(from, to),
  }
}

/** Whether whole blocks are selected, and not a place or words in one. */
export const hasWholeBlocks = (selection: Selection): boolean => selection instanceof BlockSelection || (selection instanceof NodeSelection && !selection.node.isInline)

/** Whether letters in more than one line are marked. Keys mean only these letters, even where whole blocks are shown as selected. */
export const isAcross = (selection: Selection): boolean => selection instanceof TextSelection && !selection.$from.sameParent(selection.$to)

/** How many blocks somebody sees as selected. */
export const countOfShown = (selection: Selection): number => (hasWholeBlocks(selection) || isAcross(selection) ? chosenBlocks(selection).nodes.length : 0)

/** Selects the blocks between two positions as a whole. */
export function selectBlocks(tr: Transaction, start: number, end: number): void {
  const only = tr.doc.nodeAt(start)
  tr.setSelection(only && start + only.nodeSize === end ? NodeSelection.create(tr.doc, start) : BlockSelection.between(tr.doc, start, end))
}

/** Puts the cursor to the first text in a block, or to the last. A block without text is selected. */
export function enterBlock(tr: Transaction, position: number, side: 'start' | 'end' = 'start'): void {
  const node = tr.doc.nodeAt(position)
  if (!node) return
  const end = position + node.nodeSize
  const inside = side === 'start' ? Selection.findFrom(tr.doc.resolve(position), 1, true) : Selection.findFrom(tr.doc.resolve(end), -1, true)
  tr.setSelection(inside && inside.from > position && inside.to < end ? inside : NodeSelection.create(tr.doc, position))
}
