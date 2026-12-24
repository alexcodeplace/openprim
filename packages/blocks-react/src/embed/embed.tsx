import type { Attributes } from '@openprim/blocks'
import { Button, Dialog, DialogContent, DialogTitle, Field, Input, Switch } from '@openprim/ui-primitives'
import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type Ref } from 'react'
import { isSafeAddress } from '../document/shown'
import { selectBlocks } from '../editing/block-selection'
import { turnInto } from '../editing/commands'
import { backToText } from '../editing/focus'
import { change } from '../editing/history'
import { SettingsGroup, textAt, ToolButton, useShell } from '../parts'
import type { BlockEditorHost, BlockPartProps, BlockViewProps, HostEmbed } from '../types'
import { changeFor, embedAddress, serviceIn, shapeIn, shapeOf, withShape } from './address'
import { useAnswer, type Answers } from './answers'
import { selectHere, useFirstField } from './first-field'
import { RunningFrame } from './Frame'
import { AddressIcon } from './icons'
import type { EmbedBlockTexts } from './texts'

const titleOf = (values: Attributes, words: EmbedBlockTexts): string => serviceIn(values)?.title ?? words.embed

interface AddressFormProps {
  readonly words: EmbedBlockTexts
  readonly answers: Answers
  readonly host: BlockEditorHost
  readonly address: string
  readonly button: string
  readonly field?: Ref<HTMLInputElement>
  onKeyDown?(event: KeyboardEvent): void
  /** The address, and what the app says about it. */
  onAddress(url: string, found: HostEmbed | null): void
}

/** Asks for an address, and the app about it. No `form`, because the editor can stand in one. */
function AddressForm({ words, answers, host, address, button, field, onKeyDown, onAddress }: AddressFormProps) {
  const [typed, setTyped] = useState(address)
  const [isWrong, setWrong] = useState(false)
  const [isAsking, setAsking] = useState(false)
  const asking = useRef<AbortController | null>(null)
  // The text can change until the answer is there.
  const latest = useRef(onAddress)
  latest.current = onAddress
  useEffect(() => () => asking.current?.abort(), [])

  const done = async () => {
    const url = embedAddress(typed)
    setWrong(url === null)
    // An older answer must not come after this one.
    asking.current?.abort()
    setAsking(url !== null)
    if (url === null) return
    const stop = new AbortController()
    asking.current = stop
    const found = await answers.ask(url, host, stop.signal).catch(() => null)
    if (stop.signal.aborted) return
    setAsking(false)
    latest.current(url, found)
  }
  return (
    <div className="blocks-address">
      <Field label={words.address} hint={words.addressHint} {...(isWrong ? { error: words.addressError } : {})}>
        <Input
          ref={field}
          dir="ltr"
          inputMode="url"
          value={typed}
          onValueChange={setTyped}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            if (event.key !== 'Enter') return
            event.preventDefault()
            void done()
          }}
        />
      </Field>
      {/* A button that waits for the answer would not take a corrected address. */}
      <Button tone="accent" aria-busy={isAsking || undefined} onClick={() => { void done() }}>{button}</Button>
    </div>
  )
}

export const embedView = (words: EmbedBlockTexts, answers: Answers): ComponentType<BlockViewProps> => function EmbedView(view) {
  const { values, setValues, host, readOnly, selected, content, editor, position } = view
  const { texts, words: common } = useShell()
  const url = textAt(values, 'url')
  const title = titleOf(values, words)
  const { kind, html, again } = useAnswer(answers, url, host, values.previewable !== false)
  const field = useRef<HTMLInputElement>(null)
  const leave = useFirstField(field, view, !url && !readOnly)

  const box = useRef<HTMLElement>(null)

  const save = (next: string, found: HostEmbed | null) => {
    // The field or button with the focus goes away. Somebody who works elsewhere by now stays there.
    const isHere = box.current?.contains(editor.view.root.activeElement)
    setValues(changeFor(next, found, values))
    if (isHere) selectHere(view)
  }
  // The block can change until the answer is there.
  const latest = useRef({ url, save })
  latest.current = { url, save }
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  /** An answer that comes only now belongs into the block, too. */
  const tryAgain = async () => {
    asking.current?.abort()
    const stop = new AbortController()
    asking.current = stop
    const found = await answers.ask(url, host, stop.signal).catch(() => null)
    if (!found || stop.signal.aborted || latest.current.url !== url) return
    latest.current.save(url, found)
    again()
  }
  const makeLink = () => {
    const at = position()
    if (at === undefined) return
    change(editor, (tr) => {
      selectBlocks(tr, at, at + (tr.doc.nodeAt(at)?.nodeSize ?? 0))
      turnInto(tr, texts, 'core/paragraph')
    })
    editor.view.focus()
  }

  const shown = !url ? (
    readOnly ? <strong>{title}</strong> : (
      <>
        <strong>{title}</strong>
        <AddressForm words={words} answers={answers} host={host} address="" button={words.embedIt} field={field} onKeyDown={leave} onAddress={save} />
      </>
    )
  ) : kind === 'shown' ? (
    <RunningFrame title={words.previewOf(title)} html={html} isUsable={selected || readOnly} />
  ) : (
    <div className="blocks-embed-note" aria-busy={kind === 'waiting'}>
      <strong>{title}</strong>
      {isSafeAddress(url) ? <a href={url} target="_blank" rel="noopener noreferrer" dir="ltr">{url}</a> : <span dir="ltr">{url}</span>}
      {kind === 'unknown' ? <span>{words.noPreview}</span> : null}
      {kind === 'failed' ? <span>{common.previewFailed}</span> : null}
      {!readOnly && (kind === 'unknown' || kind === 'failed') ? (
        <div className="blocks-embed-actions">
          <Button size="sm" onClick={tryAgain}>{common.previewAgain}</Button>
          {texts.find('core/paragraph') ? <Button size="sm" onClick={makeLink}>{words.makeLink}</Button> : null}
        </div>
      ) : null}
    </div>
  )
  return (
    <figure ref={box} className="blocks-embed" data-empty={url ? undefined : ''}>
      <div contentEditable={false}>
        {kind === 'shown' && url ? <span className="blocks-hidden">{`${words.previewOf(title)}, ${url}`}</span> : null}
        {shown}
      </div>
      {content}
    </figure>
  )
}

export const embedToolbar = (words: EmbedBlockTexts, answers: Answers): ComponentType<BlockPartProps> => function EmbedToolbar({ values, setValues, host, editor }) {
  const { words: common, dir } = useShell()
  const [isOpen, setOpen] = useState(false)
  const url = textAt(values, 'url')
  if (!url) return null
  return (
    <>
      <ToolButton label={words.changeAddress} icon={AddressIcon} aria-haspopup="dialog" onClick={() => setOpen(true)} />
      <Dialog open={isOpen} onOpenChange={setOpen}>
        <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog" onCloseAutoFocus={backToText(editor)}>
          <DialogTitle>{words.changeAddress}</DialogTitle>
          <div className="blocks-dialog-fields">
            <AddressForm
              words={words}
              answers={answers}
              host={host}
              address={url}
              button={common.apply}
              onAddress={(next, found) => {
                if (next !== url) setValues(changeFor(next, found, values))
                setOpen(false)
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

export const embedSettings = (words: EmbedBlockTexts, answers: Answers): ComponentType<BlockPartProps> => function EmbedSettings({ values, setValues, host }) {
  const url = textAt(values, 'url')
  // The answer about the shape can come later, and the block can have changed by then.
  const latest = useRef({ url, values, setValues })
  latest.current = { url, values, setValues }
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  if (!url || values.responsive !== true) return null
  const resize = async (isOn: boolean) => {
    asking.current?.abort()
    if (!isOn) {
      const shape = shapeIn(values)
      if (shape) answers.shapes.set(url, shape)
      setValues({ allowResponsive: false, className: withShape(values) })
      return
    }
    const html = answers.known(url)?.html
    const shape = answers.shapes.get(url) ?? (html === undefined ? undefined : shapeOf(html))
    setValues({ allowResponsive: undefined, className: withShape(values, shape) || undefined })
    if (shape !== undefined) return
    const stop = new AbortController()
    asking.current = stop
    const found = await answers.ask(url, host, stop.signal).catch(() => null)
    const now = latest.current
    if (!found || stop.signal.aborted || now.url !== url || now.values.allowResponsive === false) return
    now.setValues({ className: withShape(now.values, shapeOf(found.html)) || undefined })
  }
  return (
    <SettingsGroup title={words.embed} isOpen>
      <Switch label={words.resizes} hint={words.resizesHint} checked={values.allowResponsive !== false} onCheckedChange={resize} />
    </SettingsGroup>
  )
}
