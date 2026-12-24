import type { Attributes, Json } from '@openprim/blocks'
import { mediaAddress } from '@openprim/blocks/media'
import type { Editor } from '@tiptap/core'
import { NodeSelection, type Transaction } from '@tiptap/pm/state'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BlockDocument } from '../document/block-document'
import { readInline } from '../document/inline'
import { fieldNodeName, isChildren } from '../document/names'
import { changeValues } from '../editing/commands'
import { change } from '../editing/history'
import { useShell } from '../parts'
import type { BlockViewProps, FileKind, HostFile } from '../types'

/** What the values of a block are now, at its place in the text. `null` when no block stands there. */
export function valuesAt(editor: Editor, texts: BlockDocument, position: number): Attributes | null {
  const node = editor.state.doc.nodeAt(position)
  return node && texts.valuesOf(node)
}

export type Change = { readonly [name: string]: Json | undefined }

/** A file from the library, from an upload, or one that only has an address. */
export interface Picked {
  readonly file: HostFile
  readonly kind: FileKind
  readonly from: 'library' | 'upload' | 'address'
}

/** Whether a page may load a picture, a film or a file from there. */
export const isMediaAddress = (address: string): boolean => mediaAddress(address) !== undefined

const KIND = /^(image|audio|video)\//
export const kindOfMime = (type = ''): FileKind => (KIND.exec(type)?.[1] as FileKind | undefined) ?? 'file'

const ENDINGS: readonly (readonly [FileKind, RegExp])[] = [
  ['video', /\.(?:mp4|m4v|webm|ogv|mov)$/i],
  ['audio', /\.(?:mp3|m4a|ogg|oga|opus|wav|flac|aac)$/i],
]
const pathOf = (address: string): string => address.replace(/[?#].*$/s, '')
/** What an address leads to, as far as its end says it. */
export const kindOfAddress = (address: string): FileKind => ENDINGS.find(([, ending]) => ending.test(pathOf(address)))?.[0] ?? 'image'

export const isPdf = ({ mimeType, url }: HostFile): boolean => (mimeType ? mimeType === 'application/pdf' : /\.pdf$/i.test(pathOf(url)))

/** The last part of an address, as in `photo.jpg`. */
export function endOfAddress(address: string): string {
  const end = pathOf(address).split('/').at(-1) ?? ''
  try {
    return decodeURIComponent(end)
  } catch {
    return end
  }
}

/** A name without its ending, when the app gives none. */
export const nameOf = ({ name, url }: HostFile): string => name ?? endOfAddress(url).replace(/\.[a-z\d]{1,5}$/i, '')

/** The id as WordPress saves it: a number. The id of another app stays what it is. */
export const idOf = ({ id }: HostFile): number | string | undefined => (typeof id === 'string' && /^[1-9]\d{0,14}$/.test(id) ? Number(id) : id)

/** Words as the inline HTML of a field. */
export const asHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The address of a picture in one size. The picture itself when the app does not have that one. */
export const addressIn = ({ url, sizes }: HostFile, size: string): string => {
  const found = sizes?.find(({ name }) => name === size)?.url
  return found !== undefined && mediaAddress(found) ? found : url
}

/** The values of a new block: a change without what it takes away. */
export const given = (values: Change): Attributes => (
  Object.fromEntries(Object.entries(values).flatMap(([name, value]): [string, Json][] => (value === undefined ? [] : [[name, value]])))
)

function writeFields(tr: Transaction, texts: BlockDocument, position: number, fields: Readonly<Record<string, string>>): void {
  const block = tr.doc.nodeAt(position)
  const known = block && texts.of(block)
  if (!known) return
  for (const [name, html] of Object.entries(fields)) {
    tr.doc.nodeAt(position)!.forEach((part, offset) => {
      if (part.type.name !== fieldNodeName(known.type.name, name)) return
      const start = position + 1 + offset + 1
      tr.replaceWith(start, start + part.content.size, readInline(html, tr.doc.type.schema, known.fields?.[name]))
    })
  }
}

/** New values and new texts of a block, as one undo step. */
export function fillBlock(editor: Editor, texts: BlockDocument, position: number | undefined, values: Change, fields: Readonly<Record<string, string>> = {}): void {
  if (position === undefined) return
  change(editor, (tr) => {
    changeValues(tr, position, values)
    writeFields(tr, texts, position, fields)
  })
}

/** Selects a block and goes back to the text, after its buttons are gone. */
export function backToBlock({ editor, position }: Pick<BlockViewProps, 'editor' | 'position'>): void {
  const at = position()
  if (at !== undefined && editor.state.doc.nodeAt(at)) change(editor, (tr) => tr.setSelection(NodeSelection.create(tr.doc, at)))
  editor.view.focus()
}

/** Whether blocks stand in a block. The view of a block does not hear of it by itself. */
export function useHasChildren({ editor, position }: Pick<BlockViewProps, 'editor' | 'position'>): boolean {
  const now = () => {
    const { doc } = editor.state
    const at = position()
    const block = at === undefined || at > doc.content.size ? null : doc.nodeAt(at)
    return block?.children.some((part) => isChildren(part) && part.childCount > 0) ?? false
  }
  return useSyncExternalStore((change) => {
    editor.on('transaction', change)
    return () => { editor.off('transaction', change) }
  }, now, now)
}

const isId = (id: Json | undefined): id is number | string => typeof id === 'number' || (typeof id === 'string' && id !== '')

/** What the app knows about a file. `null` until it says something. */
export function useKnownFile(id: Json | undefined): HostFile | null {
  const { host: { findFile } } = useShell()
  // An app can make this function in every render, and that is no reason to ask again.
  const latest = useRef(findFile)
  latest.current = findFile
  const canAsk = findFile !== undefined
  const [file, setFile] = useState<HostFile | null>(null)
  useEffect(() => {
    setFile(null)
    if (!canAsk || !isId(id)) return
    const stop = new AbortController()
    void askFor(latest.current, id, stop.signal).then((found) => { if (!stop.signal.aborted) setFile(found) })
    return () => stop.abort()
  }, [canAsk, id])
  return file
}

/** The same as a question. Without an answer it is `null`, and the block goes on with what it has. */
export async function askFor(findFile: ReturnType<typeof useShell>['host']['findFile'], id: Json | undefined, signal: AbortSignal): Promise<HostFile | null> {
  if (!findFile || !isId(id)) return null
  try {
    return await findFile(id, { signal })
  } catch {
    return null
  }
}
