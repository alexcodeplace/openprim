import { mediaAddress } from '@openprim/blocks/media'
import { Button } from '@openprim/ui-primitives'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AddressSetting, useShell } from '../parts'
import type { FileKind } from '../types'
import { isMediaAddress, kindOfAddress, kindOfMime, type Picked } from './files'
import type { MediaBlockTexts } from './texts'
import { addUpload, findUpload, followBlock, useUpload, type Receive, type Spot } from './uploads'

export interface WaysProps {
  readonly words: MediaBlockTexts
  /** Where the files go. */
  readonly spot: Spot
  /** What can be chosen, the most usual one first. `file` is everything. */
  readonly kinds: readonly [FileKind, ...FileKind[]]
  readonly multiple?: boolean
  /** Left out where an address alone is not enough. */
  readonly hasAddress?: boolean
  /** The message about files that did not arrive stands in here, so with `hasFailed` this has to stay. */
  readonly onPick: Receive
  /** More buttons beside these. */
  readonly children?: ReactNode
}

/** The ways to a file: an upload, the library of the app, an address. The block only gets the files that arrived. */
export function Ways({ words, spot, kinds, multiple = false, hasAddress = true, onPick, children }: WaysProps) {
  const { host: { uploadFile, chooseFiles }, say, signal, words: common } = useShell()
  const upload = useUpload(spot)
  const [isTyping, setTyping] = useState(false)
  const [isOver, setOver] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // It is called long after the render that started an upload.
  const pick = useRef(onPick)
  pick.current = onPick
  const receive: Receive = (files, at, hasFailed) => pick.current(files, at, hasFailed)
  // The block can have moved since the upload began, and is drawn by this one now.
  useEffect(() => { if (upload) upload.receive = receive }, [upload])
  // The button that somebody pressed is gone now, and the focus must not go with it.
  const wasHere = box.current?.contains(document.activeElement) ?? false
  const isStopped = useRef(false)
  useEffect(() => {
    if (wasHere || isStopped.current) box.current?.querySelector('button')?.focus()
    isStopped.current = false
  }, [upload])

  const fail = (message: string, position = spot.position) => {
    addUpload({ ...spot, position }, signal(), { message }, receive)
    say(message)
  }
  /** What came without an upload. */
  const give = (files: readonly Picked[], at = spot.position()) => {
    findUpload({ ...spot, position: () => at })?.stop()
    if (at !== undefined) pick.current(files, at, false)
  }

  const send = async (files: readonly File[]) => {
    const fitting = files.filter(({ type }) => type === '' || kinds.some((kind) => kind === 'file' || kind === kindOfMime(type))).slice(0, multiple ? undefined : 1)
    if (!uploadFile || files.length === 0) return
    if (fitting.length === 0) return fail(words.wrongFile)
    const now = addUpload(spot, signal(), { names: fitting.map(({ name }) => name).join(', ') }, receive)
    if (!now) return
    say(common.saidUploading)
    const results = await Promise.allSettled(fitting.map(async (file): Promise<Picked> => {
      const done = await uploadFile(file, { signal: now.signal })
      return { file: done, kind: kinds.includes(kindOfMime(file.type)) ? kindOfMime(file.type) : kinds[0], from: 'upload' }
    }))
    const { place: { at }, signal: { aborted } } = now
    if (aborted || at === null) return
    now.finish()
    const done = results.flatMap((result) => (result.status === 'fulfilled' && mediaAddress(result.value.file.url) ? [result.value] : []))
    const hasFailed = done.length < fitting.length
    if (hasFailed) fail(words.uploadFailed, () => at)
    if (done.length > 0) now.receive(done, at, hasFailed)
  }

  const choose = async (kind: FileKind) => {
    const start = spot.position()
    if (start === undefined) return
    const [place, ending] = [followBlock(spot.editor, start), signal()]
    const files = await (async () => chooseFiles!(kind, { multiple }))().catch(() => 'failed' as const)
    place.end()
    const { at } = place
    if (at === null || ending.aborted || files === null) return
    if (files === 'failed') return fail(words.libraryFailed, () => at)
    const usable = files.filter(({ url }) => mediaAddress(url))
    if (files.length > 0 && usable.length === 0) fail(words.addressError, () => at)
    if (usable.length > 0) give(usable.slice(0, multiple ? undefined : 1).map((file) => ({ file, kind, from: 'library' })), at)
  }

  const latest = useRef(send)
  latest.current = send
  const canUpload = uploadFile !== undefined
  useEffect(() => {
    const zone = box.current
    if (!zone || !canUpload) return
    const isFile = ({ dataTransfer }: DragEvent) => dataTransfer?.types.includes('Files') ?? false
    const over = (event: DragEvent) => {
      if (!isFile(event)) return
      event.preventDefault()
      setOver(true)
    }
    const leave = () => setOver(false)
    const drop = (event: DragEvent) => {
      setOver(false)
      if (!isFile(event)) return
      // The editor leaves an event alone that is taken already. It hears of it before React does, so this listens by itself.
      event.preventDefault()
      void latest.current([...(event.dataTransfer?.files ?? [])])
    }
    zone.addEventListener('dragover', over)
    zone.addEventListener('dragleave', leave)
    zone.addEventListener('drop', drop)
    return () => {
      zone.removeEventListener('dragover', over)
      zone.removeEventListener('dragleave', leave)
      zone.removeEventListener('drop', drop)
    }
  }, [canUpload])

  const accept = kinds.includes('file') ? undefined : kinds.map((kind) => `${kind}/*`).join()
  return (
    <div ref={box} className="blocks-ways" data-over={isOver || undefined}>
      {upload?.names !== undefined ? (
        <div className="blocks-ways-line">
          <span>{words.uploading(upload.names)}</span>
          <Button
            size="sm"
            onClick={() => {
              isStopped.current = true
              fail(words.uploadStopped)
            }}
          >
            {words.stopUpload}
          </Button>
        </div>
      ) : (
        <div className="blocks-ways-line">
          {canUpload ? <Button size="sm" onClick={() => input.current?.click()}>{words.upload}</Button> : null}
          {chooseFiles ? kinds.map((kind) => (
            <Button key={kind} size="sm" onClick={() => void choose(kind)}>{kinds.length > 1 ? words.fromLibraryOf(kind) : words.fromLibrary}</Button>
          )) : null}
          {hasAddress ? <Button size="sm" aria-expanded={isTyping} onClick={() => setTyping(!isTyping)}>{words.fromAddress}</Button> : null}
          {children}
        </div>
      )}
      {upload?.message !== undefined ? <p className="blocks-ways-message">{upload.message}</p> : null}
      {canUpload && upload?.names === undefined ? <p className="blocks-ways-hint">{multiple ? words.dropFiles : words.dropFile}</p> : null}
      {isTyping && upload?.names === undefined ? (
        <AddressSetting
          autoFocus
          label={words.address}
          value=""
          error={words.addressError}
          isAllowed={isMediaAddress}
          onSave={(address) => {
            if (address) give([{ file: { url: address }, kind: kinds.length > 1 ? kindOfAddress(address) : kinds[0], from: 'address' }])
          }}
          onLeave={() => setTyping(false)}
        />
      ) : null}
      {canUpload ? (
        <input
          ref={input}
          type="file"
          hidden
          tabIndex={-1}
          aria-label={words.upload}
          accept={accept}
          multiple={multiple}
          onChange={({ target }) => {
            const files = [...(target.files ?? [])]
            // The same file can be chosen again.
            target.value = ''
            void send(files)
          }}
        />
      ) : null}
    </div>
  )
}
