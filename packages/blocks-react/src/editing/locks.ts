import type { Attributes } from '@openprim/blocks'
import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as DocumentNode, ResolvedPos } from '@tiptap/pm/model'
import { Plugin, type Selection, type Transaction } from '@tiptap/pm/state'
import { AttrStep, ReplaceStep, type Step } from '@tiptap/pm/transform'
import { closedBlock } from '../document/closed'
import { CLOSED, isBlock, isChildren } from '../document/names'
import { chosenBlocks } from './block-selection'

/* A block can be locked by itself, with `lock`, or by a block around it, with `templateLock`. Its own word counts first. */

/** What may not be done with a block. */
export interface Lock {
  readonly move: boolean
  readonly remove: boolean
}

/** What a block says about the ones in it. With `insert` they can still change places. */
type InnerLock = 'all' | 'insert' | 'contentOnly' | false

const attributesOf = (node: DocumentNode): Attributes =>
  (node.type.name === CLOSED ? closedBlock(node).attributes : (node.attrs.values as Attributes | undefined)) ?? {}

function innerLock(node: DocumentNode, around: InnerLock): InnerLock {
  const { templateLock } = attributesOf(node)
  return templateLock === 'all' || templateLock === 'insert' || templateLock === 'contentOnly' || templateLock === false ? templateLock : around
}

function lockOf(node: DocumentNode, around: InnerLock): Lock {
  const { lock } = attributesOf(node)
  const { move, remove } = typeof lock === 'object' && lock !== null && !Array.isArray(lock) ? (lock as Attributes) : {}
  return {
    move: typeof move === 'boolean' ? move : around === 'all' || around === 'contentOnly',
    remove: typeof remove === 'boolean' ? remove : around !== false,
  }
}

/** What the blocks around a place say about the ones that stand in it. */
export function innerLockAt($at: ResolvedPos, depth = $at.depth): InnerLock {
  let lock: InnerLock = false
  for (let at = 1; at <= depth; at += 1) if (isBlock($at.node(at))) lock = innerLock($at.node(at), lock)
  return lock
}

/** What may not be done with the selected blocks, and whether others may come beside them. */
export function chosenLock(selection: Selection): Lock & { readonly insert: boolean } {
  const { depth, nodes } = chosenBlocks(selection)
  const around = innerLockAt(selection.$from, depth)
  const locks = nodes.map((node) => lockOf(node, around))
  return { move: locks.some(({ move }) => move), remove: locks.some(({ remove }) => remove), insert: around !== false }
}

/** The same for one block, and what the blocks around it say. */
export function lockAt(document: DocumentNode, position: number): Lock & { readonly isFromAround: boolean } {
  const $at = document.resolve(position)
  const around = innerLockAt($at)
  return { ...lockOf($at.nodeAfter!, around), isFromAround: around !== false }
}

const known = new WeakMap<DocumentNode, boolean>()
/** Whether a block in a text says anything about locks. Asked with every letter, so what did not change is not read again. */
function hasLocks(node: DocumentNode): boolean {
  const found = known.get(node)
  if (found !== undefined) return found
  const { lock, templateLock } = attributesOf(node)
  const has = lock !== undefined || Boolean(templateLock) || (!node.inlineContent && node.children.some(hasLocks))
  known.set(node, has)
  return has
}

/** A block stays the same one when its words or its settings change. */
const idOf = (node: DocumentNode): unknown => node.attrs.origin ?? attributesOf(node).lock ?? node.attrs

interface Held {
  readonly id: unknown
  readonly lock: Lock
}
interface Holder {
  readonly around: InnerLock
  readonly blocks: Held[]
  /** A copy has the same id until the text is read again. */
  count: number
}

function holdersIn(document: DocumentNode): Map<unknown, Holder> {
  const holders = new Map<unknown, Holder>()
  const collect = (parent: DocumentNode, id: unknown, around: InnerLock) => {
    const holder = holders.get(id) ?? { around, blocks: [], count: 0 }
    holder.count += 1
    holders.set(id, holder)
    parent.forEach((block) => {
      const own = idOf(block)
      holder.blocks.push({ id: own, lock: lockOf(block, around) })
      const inside = block.children.find(isChildren)
      if (inside) collect(inside, own, innerLock(block, around))
    })
  }
  collect(document, 'document', false)
  return holders
}

/** The blocks that are not among the others. One that is there twice counts twice. */
function without(blocks: readonly Held[], others: readonly Held[]): Held[] {
  const left = others.map(({ id }) => id)
  return blocks.filter(({ id }) => {
    const at = left.indexOf(id)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
}

function countIn(holders: ReadonlyMap<unknown, Holder>): Map<unknown, number> {
  const counts = new Map<unknown, number>()
  for (const { blocks } of holders.values()) for (const { id } of blocks) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
}

/** Whether every locked block is still where it has to be. What goes together with the block around it may go. */
export function keepsLocks(before: DocumentNode, after: DocumentNode): boolean {
  if (!hasLocks(before)) return true
  const [old, now] = [holdersIn(before), holdersIn(after)]
  const [countBefore, countNow] = [countIn(old), countIn(now)]
  for (const [id, { around, blocks, count }] of old) {
    const { blocks: left, count: countLeft } = now.get(id) ?? { blocks: [], count: 0 }
    if (around !== false && countLeft <= count && without(left, blocks).length > 0) return false
    for (const { id: gone, lock } of without(blocks, left)) {
      const isElsewhere = (countNow.get(gone) ?? 0) >= countBefore.get(gone)!
      if (isElsewhere ? lock.move || around !== false : lock.remove && countLeft >= count) return false
    }
    const fixed = new Set(blocks.filter(({ lock }) => lock.move).map((block) => block.id))
    const order = (all: readonly Held[]) => all.map((block) => block.id).filter((one) => fixed.has(one))
    const [first, next] = [order(blocks), order(left)]
    if (next.length === first.length && next.some((one, index) => one !== first[index])) return false
  }
  return true
}

/** Whether a step only changes settings, or letters in one line, as nearly every one does. Then no block moves. */
function staysInLine(step: Step, before: DocumentNode): boolean {
  if (step instanceof AttrStep) return true
  if (!(step instanceof ReplaceStep)) return false
  const $from = before.resolve(step.from)
  return $from.parent.inlineContent && step.to <= $from.end() && step.slice.openStart === 0 && step.slice.openEnd === 0
}

const FREELY = 'openprim-freely'
/** For what somebody does on purpose with the code of a text or a block. Locks do not stop it. */
export const freely = (tr: Transaction): Transaction => tr.setMeta(FREELY, true)

/** Stops every change that would move or delete a locked block, whichever key, button or extension it comes from. */
export const lockKeeper = (onRefused: () => void) => Extension.create({
  name: 'lockKeeper',
  addProseMirrorPlugins: () => [new Plugin({
    filterTransaction(tr) {
      if (!tr.docChanged || tr.getMeta(FREELY) || isHistoryTransaction(tr)) return true
      if (tr.steps.every((step, index) => staysInLine(step, tr.docs[index]!)) || keepsLocks(tr.before, tr.doc)) return true
      onRefused()
      return false
    },
  })],
})
