import type { Attributes, Json } from '@openprim/blocks'
import { linkAddress, mediaAddress } from '@openprim/blocks/media'
import { Button, Select, Switch } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { useId, useState } from 'react'
import { chosenBlocks } from '../editing/block-selection'
import { AddressSetting, textAt, TextSetting, useShell } from '../parts'
import type { BlockPartProps, FileKind, HostFile } from '../types'
import { addressIn, endOfAddress, type Change, type Picked } from './files'
import type { MediaBlockTexts } from './texts'
import type { Spot } from './uploads'
import { Ways } from './ways'

/* The settings that several blocks for pictures, films and files have. */

type Part = Pick<BlockPartProps, 'values' | 'setValues'>
type Options = Readonly<Record<string, string>>

/** One of several, with the one that the content has when it is none of the usual ones. */
export function Choice({ label, options, value, onChange }: { readonly label: string; readonly options: Options; readonly value: string; onChange(value: string): void }) {
  const known = value in options ? options : { ...options, [value]: value }
  return <Select label={label} value={value} options={Object.entries(known).map(([key, title]) => ({ value: key, label: title }))} onValueChange={onChange} />
}

/** Yes or no. The usual answer is not saved. */
export function Flag({ name, label, hint, isUsual = false, values, setValues }: Part & { readonly name: string; readonly label: string; readonly hint?: string; readonly isUsual?: boolean }) {
  const isOn = typeof values[name] === 'boolean' ? values[name] : isUsual
  return <Switch label={label} {...(hint ? { hint } : {})} checked={isOn} onCheckedChange={(next) => setValues({ [name]: next === isUsual ? undefined : next })} />
}

export function NumberSetting({ label, hint, value, least, most, onChange }: {
  readonly label: string
  readonly hint?: string
  readonly value: Json | undefined
  readonly least: number
  readonly most: number
  /** `undefined` when somebody emptied it. */
  onChange(value: number | undefined): void
}) {
  return (
    <TextSetting
      label={label}
      {...(hint ? { hint } : {})}
      inputMode="numeric"
      value={typeof value === 'number' ? String(value) : ''}
      onChange={(typed) => {
        const next = Math.round(Number(typed))
        if (typed === '') onChange(undefined)
        else if (!Number.isNaN(next)) onChange(Math.min(most, Math.max(least, next)))
      }}
    />
  )
}

/** Words that describe a picture for people who do not see it. */
export function AltSetting({ words, name, values, setValues }: Part & { readonly words: MediaBlockTexts; readonly name: string }) {
  return <TextSetting label={words.alt} hint={words.altHint} value={textAt(values, name)} onChange={(alt) => setValues({ [name]: alt || undefined })} />
}

const RATIOS = ['1', '4/3', '3/4', '3/2', '2/3', '16/9', '9/16']

export function RatioSetting({ words, value, usual, onChange }: { readonly words: MediaBlockTexts; readonly value: string; readonly usual: string; onChange(value: string): void }) {
  const { words: common } = useShell()
  const options: Options = { [usual]: words.original, ...Object.fromEntries(RATIOS.map((ratio) => [ratio, words.ratio(ratio === '1' ? '1:1' : ratio.replace('/', ':'))])) }
  // An object would put "1" first, whatever the order.
  return <Select label={common.aspectRatio} value={value} options={[usual, ...RATIOS, ...(value in options ? [] : [value])].map((ratio) => ({ value: ratio, label: options[ratio] ?? ratio }))} onValueChange={onChange} />
}

/** The size that the app made of a picture. Only there when the app has several. */
export function SizeSetting({ words, file, value, onChange }: { readonly words: MediaBlockTexts; readonly file: HostFile | null; readonly value: string; onChange(size: string, address: string): void }) {
  const { words: common } = useShell()
  const sizes = (file?.sizes ?? []).filter(({ url }) => mediaAddress(url))
  if (!file || sizes.length === 0) return null
  const isKnown = value === '' || sizes.some(({ name }) => name === value)
  return (
    <Select
      label={words.size}
      value={value}
      options={[...(value === '' ? [{ value: '', label: common.standard }] : []), ...sizes.map(({ name, title }) => ({ value: name, label: title })), ...(isKnown ? [] : [{ value, label: value }])]}
      onValueChange={(size) => onChange(size, addressIn(file, size))}
    />
  )
}

/** The point that stays in sight when a part of a picture is cut off. */
export function FocalSetting({ words, values, setValues }: Part & { readonly words: MediaBlockTexts }) {
  const at = (axis: 'x' | 'y') => Number(textAt(values, 'focalPoint', axis) || 0.5)
  const set = (axis: 'x' | 'y') => (percent: number | undefined) => {
    const point = { x: at('x'), y: at('y'), [axis]: (percent ?? 50) / 100 }
    setValues({ focalPoint: point.x === 0.5 && point.y === 0.5 ? undefined : point })
  }
  return (
    <>
      <NumberSetting label={words.focalX} hint={words.focalHint} value={Math.round(at('x') * 100)} least={0} most={100} onChange={set('x')} />
      <NumberSetting label={words.focalY} hint={words.focalHint} value={Math.round(at('y') * 100)} least={0} most={100} onChange={set('y')} />
    </>
  )
}

/** A file of the block that is selected, and whose settings are open. */
export const chosenSpot = (editor: Editor, slot: string): Spot => ({ editor, slot, position: () => chosenBlocks(editor.state.selection).start })

/** A file that belongs to a block beside its own one, such as the picture before a film starts. */
export function FileSetting({ words, label, spot, kind, value, onChange }: {
  readonly words: MediaBlockTexts
  readonly label: string
  readonly spot: Spot
  readonly kind: FileKind
  readonly value: string
  /** `undefined` when somebody took it away. `at` is where the block stands by then. */
  onChange(picked: Picked | undefined, at: number): void
}) {
  const id = useId()
  const takeAway = () => {
    const at = spot.position()
    if (at !== undefined) onChange(undefined, at)
  }
  return (
    <div role="group" aria-labelledby={id} className="blocks-setting">
      <span id={id} className="blocks-setting-label">{label}</span>
      {value ? <span className="blocks-file-name">{endOfAddress(value)}</span> : null}
      <Ways words={words} spot={spot} kinds={[kind]} onPick={([picked], at) => onChange(picked, at)}>
        {value ? <Button size="sm" onClick={takeAway}>{words.takeAway}</Button> : null}
      </Ways>
    </div>
  )
}

const NEW_TAB = ['noreferrer', 'noopener']
const NO_LINK: Change = { href: undefined, linkTarget: undefined, rel: undefined, linkClass: undefined, lightbox: undefined, linkDestination: 'none' }

/** Where a picture leads after another choice. `null` when the app does not say where that is. */
export function leadTo(destination: string, url: string, file: HostFile | null): Change | null {
  if (destination === 'media') {
    const href = mediaAddress(file?.url ?? url)
    return href ? { linkDestination: 'media', href, lightbox: undefined } : null
  }
  if (destination === 'attachment') return file?.page && mediaAddress(file.page) ? { linkDestination: 'attachment', href: file.page, lightbox: undefined } : null
  if (destination === 'lightbox') return { ...NO_LINK, lightbox: { enabled: true } }
  return NO_LINK
}

const destinationOf = (values: Attributes): string => {
  if (textAt(values, 'href')) return ['media', 'attachment'].find((name) => name === values.linkDestination) ?? 'custom'
  return (values.lightbox as Attributes | undefined)?.enabled === true ? 'lightbox' : 'none'
}

/** Where a click on the picture of a block leads. */
export function LinkSettings({ words, url, file, canEnlarge, values, setValues }: Part & {
  readonly words: MediaBlockTexts
  readonly url: string
  readonly file: HostFile | null
  readonly canEnlarge: boolean
}) {
  const { words: common } = useShell()
  const [isOwn, setOwn] = useState(false)
  const found = destinationOf(values)
  const destination = isOwn ? 'custom' : found
  const rel = textAt(values, 'rel').split(/\s+/).filter(Boolean)
  const others = rel.filter((word) => !NEW_TAB.includes(word))
  const save = (href: string | undefined) => {
    setOwn(false)
    setValues(href === undefined ? NO_LINK : { href, linkDestination: 'custom', lightbox: undefined })
  }
  return (
    <>
      <Choice
        label={words.linkTo}
        value={destination}
        options={{
          none: words.linkToNothing,
          custom: words.linkToAddress,
          media: words.linkToFile,
          ...(file?.page || found === 'attachment' ? { attachment: words.linkToPage } : {}),
          ...(canEnlarge ? { lightbox: words.linkToLarge } : {}),
        }}
        onChange={(next) => {
          setOwn(next === 'custom')
          const change = next === 'custom' ? null : leadTo(next, url, file)
          if (change) setValues(change)
        }}
      />
      {destination === 'custom' ? (
        <AddressSetting
          label={common.linkAddress}
          value={textAt(values, 'href')}
          error={words.linkError}
          isAllowed={(address) => linkAddress(address) !== undefined}
          onSave={save}
          onChoose={(link) => save(link.url)}
        />
      ) : null}
      {textAt(values, 'href') ? (
        <Switch
          label={common.linkNewTab}
          checked={values.linkTarget === '_blank'}
          onCheckedChange={(isOn) => setValues({ linkTarget: isOn ? '_blank' : undefined, rel: [...others, ...(isOn ? NEW_TAB : [])].join(' ') || undefined })}
        />
      ) : null}
    </>
  )
}
