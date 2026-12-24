import type { Editor, EditorEvents } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { useSyncExternalStore } from 'react'
import type { Picked } from './files'

/* Files on their way to a block. They belong to the block and not to what shows it, because a block that moves is drawn again. */

export interface Followed {
  /** Where the block stands now. `null` when it is gone. */
  readonly at: number | null
  end(): void
}

function placesOf(document: DocumentNode, node: DocumentNode): number[] {
  const places: number[] = []
  document.descendants((one, place) => { if (one === node) places.push(place) })
  return places
}

/** Follows a block through every change, also to another place. `onChange` runs after each one. */
export function followBlock(editor: Editor, position: number, onChange: () => void = () => undefined): Followed {
  let at: number | null = position
  let node = editor.state.doc.nodeAt(position)
  const follow = ({ transaction, appendedTransactions }: EditorEvents['transaction']) => {
    const changes = [transaction, ...appendedTransactions].filter(({ docChanged }) => docChanged)
    if (at === null || changes.length === 0) return
    for (const { before, doc, mapping } of changes) {
      if (at === null || !node) break
      const start: number = at
      const block: DocumentNode = node
      const { pos, deletedAfter }: { pos: number; deletedAfter: boolean } = mapping.mapResult(start)
      const first = doc.nodeAt(pos)
      // One that was split, or got another one before it, still begins here with its values.
      const isHere = !deletedAfter || (mapping.map(start + block.nodeSize, -1) > pos && first?.type === block.type && first.attrs.values === block.attrs.values)
      if (isHere) at = pos
      else {
        // A block that moved is still the same node. So is a copy of it, but that one stood elsewhere before.
        const copies = placesOf(before, block).filter((place) => place !== start).map((place) => mapping.map(place))
        at = placesOf(doc, block).find((place) => !copies.includes(place)) ?? null
      }
      node = at === null ? null : doc.nodeAt(at)
    }
    onChange()
  }
  editor.on('transaction', follow)
  return {
    get at() { return at },
    end: () => { editor.off('transaction', follow) },
  }
}

/** A place for files: a block, and which of its files it is. */
export interface Spot {
  readonly editor: Editor
  readonly slot: string
  position(): number | undefined
}

/** `at` is where the block stands by then. `hasFailed` says that others did not arrive. */
export type Receive = (files: readonly Picked[], at: number, hasFailed: boolean) => void

type Shown =
  /** The files that are on their way. */
  | { readonly names: string; readonly message?: never }
  /** Why nothing came. It stays until somebody tries again. */
  | { readonly names?: never; readonly message: string }

export type Upload = Shown & {
  readonly slot: string
  readonly place: Followed
  readonly signal: AbortSignal
  /** What shows the block now takes the files. */
  receive: Receive
  /** The files are there. */
  finish(): void
  stop(): void
}

interface Store {
  readonly uploads: Set<Upload>
  readonly listeners: Set<() => void>
}

const stores = new WeakMap<Editor, Store>()

function storeOf(editor: Editor): Store {
  const store = stores.get(editor) ?? { uploads: new Set(), listeners: new Set() }
  stores.set(editor, store)
  return store
}

export function findUpload({ editor, slot, position }: Spot): Upload | undefined {
  const at = position()
  return at === undefined ? undefined : [...storeOf(editor).uploads].find((upload) => upload.slot === slot && upload.place.at === at)
}

/** Shows files on their way or a message at a block. It ends with the block, and with `signal`: the text that is open now. */
export function addUpload(spot: Spot, signal: AbortSignal, shown: Shown, receive: Receive): Upload | null {
  const at = spot.position()
  if (at === undefined || signal.aborted) return null
  findUpload(spot)?.stop()
  const { uploads, listeners } = storeOf(spot.editor)
  const tell = () => { for (const listener of [...listeners]) listener() }
  const stopping = new AbortController()
  const finish = () => {
    place.end()
    signal.removeEventListener('abort', stop)
    uploads.delete(upload)
    tell()
  }
  const stop = () => {
    finish()
    stopping.abort()
  }
  const place: Followed = followBlock(spot.editor, at, () => (place.at === null ? stop() : tell()))
  const upload: Upload = { ...shown, slot: spot.slot, place, signal: stopping.signal, receive, finish, stop }
  signal.addEventListener('abort', stop)
  uploads.add(upload)
  tell()
  return upload
}

/** What is on its way to a place, or why it did not come. */
export function useUpload(spot: Spot): Upload | undefined {
  const now = () => findUpload(spot)
  return useSyncExternalStore((listener) => {
    const { listeners } = storeOf(spot.editor)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, now, now)
}
