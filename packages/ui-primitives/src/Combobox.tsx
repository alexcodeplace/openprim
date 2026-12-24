import * as React from 'react'
import { useList, type Page } from '@openprim/util/react'
import { Button } from './Button'
import { useHeld } from './choice'
import { cn } from './cva'
import { errorText } from './error-text'
import { FieldContext, FieldFrame, useFieldControl, type LabelProps } from './Field'
import { Input } from './Input'

export interface ComboboxOption {
  value: string
  label: string
  /** A second line in smaller words. */
  description?: string
  disabled?: boolean
}

export interface ComboboxRequest {
  /** What somebody has typed. Empty when the list opens. */
  query: string
  /** Where the page starts. Missing for the first one. */
  cursor?: string
  signal: AbortSignal
}

export interface ComboboxTexts {
  loading: string
  empty: string
  more: string
  retry: string
  results(count: number, more: boolean): string
  remove(label: string): string
}

const TEXTS: ComboboxTexts = {
  loading: 'Loading…',
  empty: 'Nothing found.',
  more: 'Show more',
  retry: 'Try again',
  results: (count, more) => `${count}${more ? ' or more' : ''} ${count === 1 && !more ? 'result' : 'results'}`,
  remove: (label) => `Remove ${label}`,
}

interface ListProps<T extends ComboboxOption> extends LabelProps {
  /** The whole list. */
  options?: readonly T[]
  /** Or a function that asks your server for the part that fits. */
  load?(request: ComboboxRequest): Promise<Page<T>>
  placeholder?: string
  disabled?: boolean
  id?: string
  /** Your own words, for example in another language. */
  texts?: Partial<ComboboxTexts>
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
}

export type ComboboxProps<T extends ComboboxOption = ComboboxOption> = ListProps<T> &
  (
    | { multiple?: false; value?: T | null; defaultValue?: T | null; onValueChange?(value: T | null): void }
    | { multiple: true; value?: readonly T[]; defaultValue?: readonly T[]; onValueChange?(value: T[]): void }
  )

type ControlProps<T extends ComboboxOption> = Omit<ListProps<T>, keyof LabelProps | 'id'> & {
  multiple?: boolean
  value?: T | readonly T[] | null
  defaultValue?: T | readonly T[] | null
  onValueChange?(value: T | T[] | null): void
}

/** So many show at once from a list that is here already. */
const PART = 50
const WAIT_MS = 200
const NOTHING = { items: [], nextCursor: null }

const asList = <T,>(value: T | readonly T[] | null | undefined): readonly T[] => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value as T])
const has = (options: readonly ComboboxOption[], option: ComboboxOption) => options.some(({ value }) => value === option.value)

function ComboboxControl<T extends ComboboxOption>({
  options, load, multiple = false, value, defaultValue, onValueChange, placeholder, disabled, texts: ownTexts, className, ...aria
}: ControlProps<T>) {
  const field = useFieldControl()
  const listId = React.useId()
  const texts = { ...TEXTS, ...ownTexts }
  const root = React.useRef<HTMLDivElement>(null)
  const input = React.useRef<HTMLInputElement>(null)

  const [own, setOwn] = React.useState(() => asList(defaultValue))
  const chosen = asList(useHeld<T | readonly T[] | null>(value, own))

  const [open, setOpen] = React.useState(false)
  // `null` until somebody types. So the field shows the choice, and the list opens whole.
  const [typed, setTyped] = React.useState<string | null>(null)
  const [asked, setAsked] = React.useState('')
  const [pointed, setPointed] = React.useState<number | null>(null)
  const [count, setCount] = React.useState(PART)
  const query = (typed ?? '').trim()

  React.useEffect(() => {
    if (query === asked) return
    const timer = setTimeout(() => setAsked(query), WAIT_MS)
    return () => clearTimeout(timer)
  }, [query, asked])

  const asks = open && load !== undefined
  const found = useList<T>(({ cursor, signal }) => (asks ? load({ query: asked, cursor, signal }) : Promise.resolve(NOTHING)), [asks, asked], { keepData: true })
  const fitting = (options ?? []).filter(({ label, description = '' }) => `${label} ${description}`.toLowerCase().includes(query.toLowerCase()))
  const items = load ? found.items : fitting.slice(0, count)
  const hasMore = load ? found.hasMore : fitting.length > count
  const busy = asks && (found.loading || query !== asked)
  const showMore = () => (load ? void found.loadMore() : setCount((before) => before + PART))
  // After typing, Enter takes the first one.
  const active = Math.min(pointed ?? (query ? 0 : -1), items.length - 1)

  const close = React.useCallback(() => {
    setOpen(false)
    setTyped(null)
    setAsked('')
    setPointed(null)
    setCount(PART)
  }, [])

  const start = React.useRef(chosen)
  const restart = React.useRef(() => {})
  restart.current = () => {
    close()
    if (chosen.length !== start.current.length || !chosen.every((option) => has(start.current, option))) change(start.current)
  }
  React.useEffect(() => {
    const form = root.current?.closest('form')
    if (!form) return
    const reset = () => restart.current()
    form.addEventListener('reset', reset)
    return () => form.removeEventListener('reset', reset)
  }, [])

  React.useEffect(() => {
    if (!open) return
    // Before a dialog around it hears the key, which would close, too.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || !root.current?.contains(event.target as Node)) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [open, close])

  React.useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, listId])

  function change(next: readonly T[]) {
    setOwn(next)
    onValueChange?.(multiple ? [...next] : (next[0] ?? null))
  }

  function pick(option: T | undefined) {
    if (!option || option.disabled) return
    if (!multiple) {
      change([option])
      return close()
    }
    change(has(chosen, option) ? chosen.filter(({ value: other }) => other !== option.value) : [...chosen, option])
    setTyped(null)
    setPointed(null)
  }

  function remove(option: T) {
    change(chosen.filter(({ value: other }) => other !== option.value))
    input.current?.focus()
  }

  function type(text: string) {
    setTyped(text)
    setPointed(null)
    setCount(PART)
    setOpen(true)
    if (!multiple && text === '' && chosen.length > 0) change([])
  }

  function press(event: React.KeyboardEvent<HTMLInputElement>) {
    // Somebody writes a sign that takes several keys.
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) return setOpen(true)
      if (event.key === 'ArrowUp') return setPointed(Math.max(active - 1, 0))
      if (active === items.length - 1 && hasMore) showMore()
      setPointed(Math.min(active + 1, items.length - 1))
    } else if (event.key === 'Enter' && open) {
      event.preventDefault()
      if (!busy) pick(items[active])
    } else if (event.key === 'Backspace' && multiple && !typed && chosen.length > 0) {
      change(chosen.slice(0, -1))
    }
  }

  const status = !open ? '' : busy ? texts.loading : found.error && load ? '' : items.length > 0 ? texts.results(items.length, hasMore) : texts.empty
  return (
    <div
      ref={root}
      className={cn('flex min-w-0 flex-col gap-2', className)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close()
      }}
    >
      {multiple && chosen.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {chosen.map((option) => (
            <li key={option.value} className="inline-flex items-center gap-1 rounded-md bg-[var(--openprim-accent-3)] py-1 ps-2 pe-1 text-sm text-[var(--openprim-accent-11)]">
              {option.label}
              <button
                type="button"
                aria-label={texts.remove(option.label)}
                disabled={disabled}
                className="inline-flex h-6 w-6 items-center justify-center rounded-sm hover:bg-[var(--openprim-accent-5)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)]"
                onClick={() => remove(option)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="relative">
        {/* The form gets the choice, and not what somebody has typed. */}
        <FieldContext.Provider value={field && { ...field, name: undefined }}>
          <Input
            ref={input}
            role="combobox"
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
            placeholder={placeholder}
            disabled={disabled}
            value={typed ?? (multiple ? '' : (chosen[0]?.label ?? ''))}
            onValueChange={type}
            onKeyDown={press}
            onClick={() => setOpen(true)}
            {...aria}
          />
        </FieldContext.Provider>
        {open ? (
          <div
            className="absolute inset-x-0 top-full z-[var(--openprim-z-popover)] mt-1 max-h-80 overflow-y-auto rounded-lg border border-border bg-surface p-1 text-sm text-fg shadow-[var(--openprim-shadow-md)]"
            // The field keeps the focus.
            onMouseDown={(event) => event.preventDefault()}
          >
            <ul
              id={listId}
              role="listbox"
              aria-label={aria['aria-label']}
              aria-labelledby={aria['aria-label'] ? undefined : (aria['aria-labelledby'] ?? field?.labelId)}
              aria-multiselectable={multiple || undefined}
              aria-busy={busy || undefined}
              className="m-0 list-none p-0"
            >
              {items.map((option, index) => {
                const selected = has(chosen, option)
                return (
                  <li
                    key={option.value}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={option.disabled || undefined}
                    data-active={index === active || undefined}
                    className="relative flex min-h-[var(--openprim-touch-min)] cursor-default flex-col justify-center rounded-sm py-1.5 ps-8 pe-2 data-[active]:bg-[var(--openprim-accent-4)] data-[active]:text-[var(--openprim-accent-11)] aria-disabled:opacity-[var(--openprim-opacity-disabled)]"
                    onMouseMove={() => index !== active && setPointed(index)}
                    onClick={() => pick(option)}
                  >
                    {selected ? <span aria-hidden className="absolute inset-y-0 start-2 inline-flex items-center">✓</span> : null}
                    <span>{option.label}</span>
                    {option.description ? <span className="text-fg-muted">{option.description}</span> : null}
                  </li>
                )
              })}
            </ul>
            {load && found.error ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 p-2 text-danger">
                <span>{errorText(found.error)}</span>
                {/* The button is gone then, so the field gets the focus. */}
                <Button size="sm" onClick={() => { input.current?.focus(); found.reload() }}>{texts.retry}</Button>
              </div>
            ) : items.length === 0 ? (
              <p className="m-0 p-2 text-fg-muted">{busy ? texts.loading : texts.empty}</p>
            ) : hasMore ? (
              <Button size="sm" tone="fg" tabIndex={-1} aria-busy={found.loadingMore || undefined} onClick={showMore}>{texts.more}</Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <p role="status" className="sr-only">{status}</p>
      {field?.name ? chosen.map((option) => <input key={option.value} type="hidden" name={field.name} value={option.value} disabled={disabled} />) : null}
    </div>
  )
}

/** One or several choices from a list that is too long to show: people type, and it finds. */
export function Combobox<T extends ComboboxOption = ComboboxOption>({ id, label, hint, error, required, name, ...control }: ComboboxProps<T>) {
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} required={required} name={name}>
      <ComboboxControl {...(control as unknown as ControlProps<T>)} />
    </FieldFrame>
  )
}
