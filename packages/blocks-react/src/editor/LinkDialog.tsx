import { Button, Dialog, DialogContent, DialogTitle, Field, Input, Switch } from '@openprim/ui-primitives'
import { getMarkRange, type Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { useState } from 'react'
import { tagOf } from '../document/formats'
import { backToText } from '../editing/focus'
import { change } from '../editing/history'
import { readAddress } from '../parts/address'
import { LinkField } from '../parts/LinkField'
import type { HostLink } from '../types'
import { useShell } from './shell'

/** The words that a link is about: the selected ones, or the whole link the cursor is in. */
export interface LinkPlace {
  readonly from: number
  readonly to: number
  readonly attributes: Readonly<Record<string, string>>
  readonly isLink: boolean
  /** The place holds only the two brackets that opened the window. The words of the link take their place. */
  readonly isTyped?: boolean
}

export function linkPlace({ state }: Editor): LinkPlace | null {
  const { $from, $to, from, to } = state.selection
  const type = state.schema.marks.link!
  if (!$from.parent.inlineContent || !$from.sameParent($to) || !$from.parent.type.allowsMarkType(type)) return null
  // At the start of the selection the mark stands behind the position.
  const mark = type.isInSet($from.marks()) ?? type.isInSet($from.nodeAfter?.marks ?? [])
  const range = mark ? getMarkRange($from, type, mark.attrs) ?? getMarkRange($from, type) : undefined
  if (mark && range && to <= range.to) return { from: Math.min(from, range.from), to: Math.max(to, range.to), attributes: tagOf(mark).attributes, isLink: true }
  return { from, to, attributes: {}, isLink: false }
}

export function removeLink(editor: Editor): void {
  const place = linkPlace(editor)
  if (place) change(editor, (tr) => tr.removeMark(place.from, place.to, editor.schema.marks.link!))
}

const NEW_TAB = 'noreferrer noopener'

export function LinkDialog({ editor, place, onClose }: { editor: Editor; place: LinkPlace; onClose(): void }) {
  const { words, dir } = useShell()
  const [address, setAddress] = useState(place.attributes.href ?? '')
  const [chosen, setChosen] = useState<HostLink | null>(null)
  const [text, setText] = useState('')
  const [isNewTab, setNewTab] = useState(place.attributes.target === '_blank')
  const [isWrong, setWrong] = useState(false)
  const needsWords = place.from === place.to || place.isTyped === true

  const apply = () => {
    const href = chosen?.url ?? readAddress(address)
    if (!href) {
      setWrong(true)
      return
    }
    const { href: before, target: _target, rel, 'data-id': id, 'data-type': kind, ...others } = place.attributes
    // What the old address was about does not fit another one.
    const about = chosen
      ? { ...(chosen.kind ? { 'data-type': chosen.kind.toLowerCase() } : {}), ...(chosen.id === undefined ? {} : { 'data-id': String(chosen.id) }) }
      : href === before ? { ...(kind ? { 'data-type': kind } : {}), ...(id ? { 'data-id': id } : {}) } : {}
    const otherRel = (rel ?? '').split(/\s+/).filter((word) => word && !NEW_TAB.includes(word)).join(' ')
    const newRel = [otherRel, isNewTab ? NEW_TAB : ''].filter(Boolean).join(' ')
    const wasNewTab = place.attributes.target === '_blank'
    const attributes = {
      ...others,
      href,
      ...about,
      ...(isNewTab ? { target: '_blank' } : {}),
      ...(isNewTab === wasNewTab ? (rel ? { rel } : {}) : newRel ? { rel: newRel } : {}),
    }
    change(editor, (tr) => {
      const mark = editor.schema.marks.link!.create({ tag: 'a', attributes })
      let { to } = place
      if (needsWords) {
        const shown = text.trim() || chosen?.title || address.trim()
        tr.insertText(shown, place.from, place.to)
        to = place.from + shown.length
      }
      tr.removeMark(place.from, to, mark.type).addMark(place.from, to, mark)
      tr.setSelection(TextSelection.create(tr.doc, to)).removeStoredMark(mark.type)
    })
    onClose()
  }

  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog" onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{words.link}</DialogTitle>
        <form
          className="blocks-dialog-fields"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            // A form around the editor must not be sent with it.
            event.stopPropagation()
            apply()
          }}
        >
          <LinkField
            autoFocus
            value={address}
            error={isWrong ? words.linkWrong : undefined}
            onChange={(typed) => {
              setAddress(typed)
              setChosen(null)
              setWrong(false)
            }}
            onChoose={(link) => {
              setAddress(link.url)
              setChosen(link)
              setWrong(false)
            }}
          />
          {needsWords ? <Field label={words.linkWords}><Input value={text} placeholder={chosen?.title} onValueChange={setText} /></Field> : null}
          <Switch label={words.linkNewTab} checked={isNewTab} onCheckedChange={setNewTab} />
          <div className="blocks-dialog-actions">
            {place.isLink ? <Button tone="danger" onClick={() => { removeLink(editor); onClose() }}>{words.removeLink}</Button> : null}
            <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
            <Button type="submit" tone="accent">{words.apply}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
