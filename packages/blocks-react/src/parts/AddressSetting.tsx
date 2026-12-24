import { Field, Input } from '@openprim/ui-primitives'
import { useRef, useState } from 'react'
import type { HostLink } from '../types'
import { readAddress } from './address'
import { LinkField } from './LinkField'
import { useTyping } from './typing'

export interface AddressSettingProps {
  readonly label: string
  readonly value: string
  /** Said about something that is no address. */
  readonly error: string
  readonly autoFocus?: boolean
  /** Which addresses may stand here. Without it, every one that a link can have. */
  readonly isAllowed?: (address: string) => boolean
  /**
   * Saves every letter that makes a complete address. A field with `onLeave` waits until somebody is done, unless this
   * says otherwise: it must not go away because of what is saved.
   */
  readonly savesTyping?: boolean
  /** `undefined` when somebody emptied it. */
  onSave(address: string | undefined): void
  /** For an address that can be a page of the site. */
  onChoose?(link: HostLink): void
  /** Escape, after some letters were saved. Without it, `onSave` gets the address from before. */
  onGiveUp?(): void
  /** Somebody is done. `isKey` says that it was with a key, so that the focus has to go somewhere. */
  onLeave?(isKey: boolean): void
}

/** An address. What is not complete is not saved. */
export function AddressSetting({ label, value, error, autoFocus = false, isAllowed = () => true, onSave, onChoose, onGiveUp, onLeave, savesTyping = !onLeave }: AddressSettingProps) {
  const typing = useTyping(value)
  const [isWrong, setWrong] = useState(false)
  // The focus also leaves a field that closes, and what was typed there is saved already, or given up.
  const isDone = useRef(false)
  /** The address before the first letter that was saved. */
  const before = useRef<string | null>(null)

  /** `undefined` for an empty text, `null` for one that is no address. */
  const read = (typed: string): string | undefined | null => {
    const text = typed.trim()
    const address = text === '' ? undefined : text === value ? value : readAddress(text)
    return address && !isAllowed(address) ? null : address
  }
  const put = (next: string) => {
    isDone.current = false
    // Undo has taken back what was saved, and this is a new beginning.
    if (!typing.isTyping) before.current = null
    typing.type(next)
    setWrong(false)
  }
  const change = (next: string) => {
    put(next)
    const address = savesTyping ? read(next) : null
    // Somebody who empties the field may be about to type another address.
    if (!address || address === value) return
    before.current ??= value
    typing.save(() => onSave(address))
  }
  const end = () => {
    before.current = null
    typing.end()
  }
  const leave = () => {
    if (!onLeave) return
    isDone.current = true
    onLeave(true)
  }
  const save = (): boolean => {
    const address = read(typing.shown)
    if (address === null) {
      put(typing.shown)
      setWrong(true)
      return false
    }
    if ((address ?? '') !== value) onSave(address)
    end()
    return true
  }
  const giveUp = () => {
    const old = before.current
    setWrong(false)
    end()
    if (old === null) return
    if (onGiveUp) onGiveUp()
    else onSave(old || undefined)
  }
  const shownError = isWrong && typing.isTyping ? error : undefined

  return (
    <div
      className="blocks-address"
      // Letters that are not saved yet are the browser's to take back.
      data-saves-letters={savesTyping && (!typing.isTyping || before.current !== null) ? '' : undefined}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (isDone.current || currentTarget.contains(relatedTarget)) return
        if (save()) onLeave?.(false)
      }}
      onKeyDown={(event) => {
        // The list of pages has taken it.
        if (event.defaultPrevented) return
        if (event.key === 'Enter') {
          event.preventDefault()
          if (save()) leave()
        } else if (event.key === 'Escape') {
          event.stopPropagation()
          giveUp()
          leave()
        }
      }}
    >
      {onChoose ? (
        <LinkField
          label={label}
          value={typing.shown}
          error={shownError}
          autoFocus={autoFocus}
          onChange={change}
          onChoose={(link) => {
            put(link.url)
            if (!isAllowed(link.url)) return setWrong(true)
            onChoose(link)
            end()
            leave()
          }}
        />
      ) : (
        <Field label={label} {...(shownError ? { error: shownError } : {})}>
          <Input dir="ltr" size="sm" inputMode="url" autoComplete="off" spellCheck={false} autoFocus={autoFocus} value={typing.shown} onValueChange={change} />
        </Field>
      )}
    </div>
  )
}
