import { Extension } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { BlockDocument } from '../document/block-document'
import { isBlock, isChildren, nodeName } from '../document/names'
import { valueAt } from '../supports/values'
import { chosenBlocks, hasWholeBlocks, selectBlocks } from './block-selection'
import { accepts, GROUP, hasFixed, rangeWithout, withChildren } from './commands'
import { chosenLock, keepsLocks } from './locks'

/* Blocks that are dropped on the side of another one stand beside it, in a row. */

/** A block, and its side as the page reads. */
export interface Beside {
  readonly position: number
  readonly side: 'start' | 'end'
}

const ROW = { layout: { type: 'flex', flexWrap: 'nowrap' } }
/** How near the edge the mouse has to be. */
const NEAR = 24

/** The innermost block at a place that can go into a row. In a row and a grid the blocks are beside each other already. */
function blockAt(document: DocumentNode, { pos, inside }: { readonly pos: number; readonly inside: number }, texts: BlockDocument): number | null {
  const group = document.type.schema.nodes[nodeName(GROUP)]?.createAndFill()
  if (!group) return null
  const $at = document.resolve(inside >= 0 ? inside : pos)
  const places = [
    ...(inside >= 0 && $at.nodeAfter && isBlock($at.nodeAfter) ? [$at] : []),
    ...Array.from({ length: $at.depth }, (_, up) => $at.depth - up).filter((depth) => isBlock($at.node(depth))).map((depth) => document.resolve($at.before(depth))),
  ]
  const $place = places.find(($one) => accepts($one.parent, $one.index(), $one.index() + 1, [group]))
  if (!$place || texts.isEmptyLine($place.nodeAfter!)) return null
  const layout = $place.depth > 0 ? valueAt(texts.valuesOf($place.node(-1)), ['layout', 'type']) : undefined
  return layout === 'flex' || layout === 'grid' ? null : $place.pos
}

/** The block whose side is under the mouse. `null` everywhere else, where a drop goes between the lines. */
export function besideAt(view: EditorView, { clientX, clientY }: MouseEvent, texts: BlockDocument): Beside | null {
  const at = view.posAtCoords({ left: clientX, top: clientY })
  const position = at && blockAt(view.state.doc, at, texts)
  const dom = position === null ? null : view.nodeDOM(position)
  if (position === null || !(dom instanceof HTMLElement)) return null
  const { left, right, top, bottom } = dom.getBoundingClientRect()
  if (right - left < 4 * NEAR) return null
  // The mouse is outside while the handle of a block is pulled straight up or down, and near the top or the bottom it means the gap there.
  const gap = (bottom - top) / 4
  if (clientX < left || clientX > right || clientY < top + gap || clientY > bottom - gap) return null
  const isRtl = getComputedStyle(view.dom).direction === 'rtl'
  if (clientX - left < NEAR) return { position, side: isRtl ? 'end' : 'start' }
  if (right - clientX < NEAR) return { position, side: isRtl ? 'start' : 'end' }
  return null
}

/** Puts new blocks beside one that is there. Returns where they went. */
export function putBeside(tr: Transaction, texts: BlockDocument, { position, side }: Beside, nodes: readonly DocumentNode[]): number | null {
  const target = tr.doc.nodeAt(position)
  const row = texts.create(GROUP, { values: ROW }, tr.doc.type.schema)
  const holder = row?.children.find(isChildren)
  if (!target || !isBlock(target) || !row || !holder || nodes.length === 0) return null
  const all = side === 'start' ? [...nodes, target] : [target, ...nodes]
  const $target = tr.doc.resolve(position)
  if (!accepts(holder, 0, 0, all) || !accepts($target.parent, $target.index(), $target.index() + 1, [row])) return null
  tr.replaceWith(position, position + target.nodeSize, withChildren(row, all))
  return position + 2 + (side === 'start' ? 0 : target.nodeSize)
}

/** Moves the selected blocks beside another one, or copies them there. */
export function dropBeside(tr: Transaction, texts: BlockDocument, beside: Beside, isCopy: boolean): boolean {
  const { start, end, nodes } = chosenBlocks(tr.selection)
  const target = tr.doc.nodeAt(beside.position)
  if (!target || hasFixed(texts, nodes) || (!isCopy && chosenLock(tr.selection).move)) return false
  // Neither beside itself, nor beside something in it or around it.
  if (beside.position < end && beside.position + target.nodeSize > start) return false
  const old = rangeWithout(texts, tr.doc, start, end)
  const before = tr.steps.length
  const place = putBeside(tr, texts, beside, nodes)
  if (place === null) return false
  let gone = 0
  if (!isCopy) {
    const added = tr.mapping.slice(before)
    const [from, to] = [added.map(old.from, 1), added.map(old.to, -1)]
    tr.delete(from, to)
    if (from < place) gone = to - from
  }
  selectBlocks(tr, place - gone, place - gone + (end - start))
  return true
}

const besideKey = new PluginKey<Beside | null>('dropBeside')

/** Whether something is dragged that can stand beside a block: whole blocks, or files. */
function isAboutBlocks(view: EditorView, event: DragEvent): boolean {
  const { node } = (view.dragging ?? {}) as { readonly node?: NodeSelection }
  if (view.dragging) return node ? isBlock(node.node) : hasWholeBlocks(view.state.selection)
  return event.dataTransfer?.types.includes('Files') ?? false
}

/** Whether what is dragged can stand there. */
function canDrop(view: EditorView, texts: BlockDocument, beside: Beside): boolean {
  if (!view.dragging) return true
  const { node } = view.dragging as { readonly node?: NodeSelection }
  const { tr } = view.state
  if (node) tr.setSelection(NodeSelection.create(tr.doc, node.from))
  return dropBeside(tr, texts, beside, false) && keepsLocks(tr.before, tr.doc)
}

/** The line at the side of a block while something is dragged there. */
export const besideLine = (texts: BlockDocument) => Extension.create({
  name: 'besideLine',

  addProseMirrorPlugins() {
    const show = (view: EditorView, next: Beside | null) => {
      const now = besideKey.getState(view.state) ?? null
      if (now?.position === next?.position && now?.side === next?.side) return false
      const shown = next && canDrop(view, texts, next) ? next : null
      if (now !== shown) view.dispatch(view.state.tr.setMeta(besideKey, shown))
      return false
    }
    return [new Plugin<Beside | null>({
      key: besideKey,
      state: {
        init: () => null,
        apply(tr, now) {
          const told = tr.getMeta(besideKey) as Beside | null | undefined
          return told !== undefined ? told : tr.docChanged ? null : now
        },
      },
      props: {
        handleDOMEvents: {
          dragover: (view, event) => show(view, view.editable && isAboutBlocks(view, event) ? besideAt(view, event, texts) : null),
          dragleave: (view, event) => (event.relatedTarget instanceof Node && view.dom.contains(event.relatedTarget) ? false : show(view, null)),
          dragend: (view) => show(view, null),
          drop: (view) => show(view, null),
        },
        decorations(state) {
          const now = besideKey.getState(state)
          const node = now && state.doc.nodeAt(now.position)
          return now && node ? DecorationSet.create(state.doc, [Decoration.node(now.position, now.position + node.nodeSize, { 'data-drop-side': now.side })]) : null
        },
      },
    })]
  },
})
