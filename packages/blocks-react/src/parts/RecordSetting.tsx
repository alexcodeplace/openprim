import { Combobox, type ComboboxOption, type ComboboxRequest } from '@openprim/ui-primitives'
import { useEffect, useRef, useState } from 'react'
import { useShell } from '../editor/shell'
import type { HostRecord, RecordKind } from '../types'
import { TextSetting } from './settings'

type RecordId = HostRecord['id']

interface RecordProps {
  readonly label: string
  /** For an app that finds no records: what to type. */
  readonly typingHint: string
  readonly kind: RecordKind
  /** For a `term`. */
  readonly taxonomy?: string
}

export interface RecordSettingProps extends RecordProps {
  /** What the content names now. */
  readonly value: RecordId | undefined
  /** `undefined` when somebody took it away. One that was typed has its id as the title. */
  onChange(record: HostRecord | undefined): void
}

export interface RecordsSettingProps extends RecordProps {
  readonly value: readonly RecordId[]
  onChange(records: readonly HostRecord[]): void
}

interface Option extends ComboboxOption {
  readonly record: HostRecord
}

/** The content has the short names of these. Everything else has a number. */
const NAMED: ReadonlySet<RecordKind> = new Set(['pattern', 'templatePart'])

/** An id as the content writes it. `null` for one that cannot stand there. */
function readId(kind: RecordKind, id: RecordId): RecordId | null {
  const text = String(id).trim()
  if (NAMED.has(kind)) return text === '' || /\s/.test(text) ? null : text
  return /^\d{1,15}$/.test(text) && Number(text) > 0 ? Number(text) : null
}

const optionOf = (record: HostRecord, label = record.title): Option => ({
  value: String(record.id), label, ...(record.about && { description: record.about }), record,
})
const typedRecord = (id: RecordId): HostRecord => ({ id, title: String(id) })

/** So long the app has for an answer when somebody typed an id, which is good without one. */
const PATIENCE = 2000
const nothingYet = () => new Promise<readonly HostRecord[]>((resolve) => { setTimeout(() => resolve([]), PATIENCE) })

/** What the app calls the records that a block names. The ids stand there until it answers. */
function useTitles(kind: RecordKind, taxonomy: string | undefined, ids: readonly RecordId[]) {
  const { host: { findRecords } } = useShell()
  // An app can make this function in every render, and that is no reason to ask again.
  const latest = useRef(findRecords)
  latest.current = findRecords
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map())
  const add = (records: readonly HostRecord[]) => setTitles((known) => new Map([...known, ...records.map(({ id, title }) => [String(id), title] as const)]))
  const asked = JSON.stringify(ids.filter((id) => !titles.has(String(id))))

  useEffect(() => {
    const unknown = JSON.parse(asked) as RecordId[]
    if (!latest.current || unknown.length === 0) return
    const stop = new AbortController()
    latest.current('', { kind, taxonomy, ids: unknown, signal: stop.signal }).then((found) => { if (!stop.signal.aborted) add(found) }, () => undefined)
    return () => stop.abort()
  }, [kind, taxonomy, asked])
  return { titles, add }
}

function Records({ label, typingHint, kind, taxonomy, value, isMultiple, onChange }: RecordsSettingProps & { readonly isMultiple: boolean }) {
  const { host, words } = useShell()
  const { titles, add } = useTitles(kind, taxonomy, value)
  const texts = {
    loading: words.linkSearching, empty: words.linkNothing, retry: words.previewAgain, results: words.recordsFound, remove: words.removeRecord,
  }
  const { findRecords } = host

  if (!findRecords) {
    return (
      <TextSetting
        label={label}
        hint={typingHint}
        value={value.join(', ')}
        inputMode={isMultiple || NAMED.has(kind) ? 'text' : 'numeric'}
        onChange={(typed) => {
          const ids = (isMultiple ? typed.split(/[\s,]+/) : [typed]).flatMap((one) => readId(kind, one) ?? [])
          onChange([...new Set(ids)].map(typedRecord))
        }}
      />
    )
  }

  const load = async ({ query, signal }: ComboboxRequest) => {
    const typed = readId(kind, query)
    const answer = findRecords(query, { kind, taxonomy, signal })
    const found = await (typed === null ? answer : Promise.race([answer, nothingYet()])).catch(() => {
      if (typed === null) throw new Error(words.recordsFailed)
      return []
    })
    const options = found.flatMap((record) => {
      const id = readId(kind, record.id)
      return id === null ? [] : [optionOf({ ...record, id })]
    })
    if (typed === null) return { items: options, nextCursor: null }
    const same = options.find((option) => option.value === String(typed))
    const own = same ?? optionOf(typedRecord(typed), words.recordTyped(String(typed)))
    const others = options.filter((option) => option !== same)
    // Enter takes the first one. A number is meant as one, but the beginning of a name is a search.
    return { items: same || !NAMED.has(kind) ? [own, ...others] : [...others, own], nextCursor: null }
  }
  const chosen = value.map((id) => optionOf({ id, title: titles.get(String(id)) ?? String(id) }))
  const change = (options: readonly Option[]) => {
    const records = options.map(({ record }) => record)
    add(records.filter(({ id, title }) => title !== String(id)))
    onChange(records)
  }
  const shared = { label, load, texts }
  // Answers about one taxonomy say nothing about another.
  const key = `${kind} ${taxonomy ?? ''}`
  return isMultiple
    ? <Combobox<Option> key={key} {...shared} multiple value={chosen} onValueChange={change} />
    : <Combobox<Option> key={key} {...shared} value={chosen[0] ?? null} onValueChange={(option) => change(option ? [option] : [])} />
}

/** One menu, user or other record of the app. */
export const RecordSetting = ({ value, onChange, ...props }: RecordSettingProps) => (
  <Records {...props} isMultiple={false} value={value === undefined || value === '' ? [] : [value]} onChange={([record]) => onChange(record)} />
)

/** Several of them. */
export const RecordsSetting = (props: RecordsSettingProps) => <Records {...props} isMultiple />
