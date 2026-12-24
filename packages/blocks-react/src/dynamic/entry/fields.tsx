import type { Attributes, Json } from '@openprim/blocks'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, Field, Input, Select, Switch } from '@openprim/ui-primitives'
import { useState } from 'react'
import { parse } from '../../document/parse'
import { focusText } from '../../editing/focus'
import { textAt, TextSetting, ToolMenu, useShell, type TextSettingProps } from '../../parts'
import type { BlockPartProps } from '../../types'
import { TitleIcon } from './icons'
import type { EntryBlockTexts } from './texts'

/* Settings that stand under one name in the values of a block. */

export type Own = Pick<BlockPartProps, 'values' | 'setValues'>

export interface OwnSetting extends Own {
  readonly name: string
  readonly label: string
  readonly hint?: string
}

/** The settings in an object among the values. What the content leaves out in it stays left out. What is taken away becomes what `defaults` says. */
export function inside({ values, setValues }: Own, name: string, defaults: Attributes): Own {
  const now = values[name] as Attributes | undefined
  return {
    values: { ...defaults, ...now },
    setValues: (change) => setValues({
      [name]: Object.fromEntries(Object.entries({ ...now, ...change }).flatMap(([key, value]): [string, Json][] => {
        const next = value === undefined ? defaults[key] : value
        return next === undefined ? [] : [[key, next]]
      })),
    }),
  }
}

/** Writes `false`, too, because many of these are on when nothing is said. */
export const FlagSetting = ({ values, setValues, name, ...about }: OwnSetting) => (
  <Switch {...about} checked={values[name] === true} onCheckedChange={(isOn) => setValues({ [name]: isOn })} />
)

export const WordsSetting = ({ values, setValues, name, ...about }: OwnSetting & Pick<TextSettingProps, 'inputMode'>) => (
  <TextSetting {...about} value={textAt(values, name)} onChange={(typed) => setValues({ [name]: typed || undefined })} />
)

/** What stands before, between or behind names. Its spaces count, and an empty one is a choice, too. */
export const SignSetting = ({ values, setValues, name, ...about }: OwnSetting) => (
  <TextSetting {...about} keepsSpaces value={textAt(values, name)} onChange={(typed) => setValues({ [name]: typed })} />
)

const wordsIn = (html: string): string => parse(html).textContent ?? ''

/** Words that the content keeps as HTML. Whoever writes tags gets them. */
export function HtmlSetting({ values, setValues, name, ...about }: OwnSetting) {
  const html = textAt(values, name)
  const isPlain = (text: string) => !/<\/?[a-z]/i.test(text)
  const written = (typed: string) => (isPlain(typed) ? typed.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') : typed)
  return <TextSetting {...about} value={isPlain(html) ? wordsIn(html) : html} onChange={(typed) => setValues({ [name]: written(typed) || undefined })} />
}

export function NumberSetting({ values, setValues, name, min = 0, max = Number.MAX_SAFE_INTEGER, isText = false, ...about }: OwnSetting & {
  readonly min?: number
  readonly max?: number
  /** WordPress writes some of the numbers that somebody typed as a text. */
  readonly isText?: boolean
}) {
  return (
    <TextSetting
      {...about}
      inputMode="numeric"
      value={textAt(values, name)}
      onChange={(typed) => {
        const count = Math.min(max, Math.max(min, Math.round(Number(typed))))
        if (typed === '') setValues({ [name]: undefined })
        else if (Number.isFinite(count)) setValues({ [name]: isText ? String(count) : count })
      }}
    />
  )
}

/** The names that a value can have, by the value. */
export type Options = Readonly<Record<string, string>>

/** Nothing chosen comes first. An object puts numbers there. */
const asList = (options: Options) => Object.entries(options)
  .map(([value, label]) => ({ value, label }))
  .sort((left, right) => Number(right.value === '') - Number(left.value === ''))

/** One of a few. A value that is none of them stays until somebody chooses another one. */
export function ChoiceSetting({ values, setValues, name, options, ...about }: OwnSetting & { readonly options: Options }) {
  const { words } = useShell()
  const value = textAt(values, name)
  const known = value in options ? options : { [value]: value || words.standard, ...options }
  return <Select {...about} value={value} options={asList(known)} onValueChange={(next) => setValues({ [name]: next || undefined })} />
}

const OWN = ' own'

/** One of a few, or something that only this site knows. `hint` says what to type then. */
export function OpenChoiceSetting({ values, setValues, name, label, hint, options }: OwnSetting & { readonly options: Options }) {
  const { words } = useShell()
  const value = textAt(values, name)
  const isKnown = value === '' || value in options
  const [isOwn, setOwn] = useState(!isKnown)
  const chosen = isOwn || !isKnown ? OWN : value
  return (
    <div className="blocks-setting">
      <Select
        label={label}
        value={chosen}
        options={asList({ ...('' in options ? {} : { '': words.standard }), ...options, [OWN]: words.ownValue })}
        onValueChange={(next) => {
          setOwn(next === OWN)
          if (next !== OWN) setValues({ [name]: next || undefined })
        }}
      />
      {chosen === OWN ? <WordsSetting values={values} setValues={setValues} name={name} label={`${label}: ${words.ownValue}`} hint={hint} /> : null}
    </div>
  )
}

const twoDigits = (count: number) => String(count).padStart(2, '0')

/** As a field for date and time writes it, in the time of whoever looks at it. */
function asLocal(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getFullYear()).padStart(4, '0')}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}T${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
}

export function TimeSetting({ values, setValues, name, label, hint }: OwnSetting) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="datetime-local"
        size="sm"
        value={asLocal(textAt(values, name))}
        onValueChange={(typed) => { if (typed) setValues({ [name]: new Date(typed).toISOString() }) }}
      />
    </Field>
  )
}

export function NewTabSetting({ values, setValues }: Own) {
  const { words } = useShell()
  return <Switch label={words.linkNewTab} checked={values.linkTarget === '_blank'} onCheckedChange={(isOn) => setValues({ linkTarget: isOn ? '_blank' : undefined })} />
}

/** Whether it is a link, and what that link does. */
export function LinkSettings({ words, label, hasTarget = true, hasRel = false, ...own }: Own & {
  readonly words: EntryBlockTexts
  readonly label: string
  readonly hasTarget?: boolean
  readonly hasRel?: boolean
}) {
  return (
    <>
      <FlagSetting {...own} name="isLink" label={label} />
      {own.values.isLink === true && hasTarget ? <NewTabSetting {...own} /> : null}
      {own.values.isLink === true && hasRel ? <WordsSetting {...own} name="rel" label={words.linkRel} hint={words.linkRelHint} /> : null}
    </>
  )
}

const LEVELS = [1, 2, 3, 4, 5, 6] as const

/** The level of a title. The block can say which ones it offers. */
export function LevelMenu({ words, values, setValues, editor, hasParagraph = false }: Own & Pick<BlockPartProps, 'editor'> & {
  readonly words: EntryBlockTexts
  readonly hasParagraph?: boolean
}) {
  const { levelOptions } = values
  const levels = Array.isArray(levelOptions) ? LEVELS.filter((level) => levelOptions.includes(level)) : LEVELS
  return (
    <ToolMenu label={words.headingLevel} icon={TitleIcon} afterwards={() => focusText(editor)}>
      <DropdownMenuRadioGroup value={textAt(values, 'level')} onValueChange={(next) => setValues({ level: Number(next) })}>
        {hasParagraph ? <DropdownMenuRadioItem value="0">{words.levelParagraph}</DropdownMenuRadioItem> : null}
        {levels.map((level) => <DropdownMenuRadioItem key={level} value={String(level)}>{words.headingOf(level)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </ToolMenu>
  )
}
