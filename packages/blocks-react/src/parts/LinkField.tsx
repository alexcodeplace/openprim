import { Field, Input } from '@openprim/ui-primitives'
import { useEffect, useId, useState } from 'react'
import { isSafeAddress } from '../document/shown'
import { useShell } from '../editor/shell'
import type { HostLink } from '../types'

export interface LinkFieldProps {
  readonly value: string
  readonly error?: string | undefined
  readonly label?: string
  readonly autoFocus?: boolean
  /** What somebody typed. */
  onChange(typed: string): void
  /** A page from the list of the app. */
  onChoose(link: HostLink): void
}

const WAIT = 250
type Search = { readonly state: 'idle' | 'searching' | 'failed' } | { readonly state: 'found'; readonly links: readonly HostLink[] }

/** An address, or words that find a page of the app. */
export function LinkField({ value, error, label, autoFocus, onChange, onChoose }: LinkFieldProps) {
  const { host, words } = useShell()
  const { findLinks } = host
  const id = useId()
  const [asked, setAsked] = useState('')
  const [search, setSearch] = useState<Search>({ state: 'idle' })
  const [active, setActive] = useState(-1)
  const links = search.state === 'found' ? search.links : []

  useEffect(() => {
    setActive(-1)
    const typed = asked.trim()
    if (!findLinks || typed.length < 2 || /^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(typed)) {
      setSearch({ state: 'idle' })
      return
    }
    const stop = new AbortController()
    const timer = setTimeout(() => {
      setSearch({ state: 'searching' })
      findLinks(typed, { signal: stop.signal }).then(
        (found) => { if (!stop.signal.aborted) setSearch({ state: 'found', links: found.filter(({ url }) => isSafeAddress(url)) }) },
        () => { if (!stop.signal.aborted) setSearch({ state: 'failed' }) },
      )
    }, WAIT)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [asked, findLinks])

  const choose = (link: HostLink) => {
    setAsked('')
    onChoose(link)
  }
  const said = { idle: '', searching: words.linkSearching, failed: words.linkFailed, found: links.length > 0 ? words.linkFound(links.length) : words.linkNothing }[search.state]
  return (
    <div className="blocks-link-field">
      <Field label={label ?? words.linkAddress} {...(findLinks ? { hint: words.linkHint } : {})} {...(error ? { error } : {})}>
        <Input
          value={value}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          {...(findLinks ? { role: 'combobox', 'aria-expanded': links.length > 0, 'aria-controls': id, 'aria-autocomplete': 'list' as const } : {})}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          onValueChange={(typed) => {
            onChange(typed)
            setAsked(typed)
          }}
          onKeyDown={(event) => {
            if (links.length === 0) return
            if (event.key === 'ArrowDown') setActive((active + 1) % links.length)
            else if (event.key === 'ArrowUp') setActive((active - 1 + links.length) % links.length)
            else if (event.key === 'Enter' && links[active]) choose(links[active])
            else return
            event.preventDefault()
          }}
        />
      </Field>
      <div id={id} role="listbox" aria-label={words.linkAddress} className="blocks-link-list" hidden={links.length === 0}>
        {links.map((link, index) => (
          <button
            type="button"
            tabIndex={-1}
            key={`${link.id ?? ''} ${link.url}`}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            className="blocks-link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(link)}
          >
            <span>{link.title}</span>
            <span className="blocks-link-about">{[link.kind, link.url].filter(Boolean).join(' – ')}</span>
          </button>
        ))}
      </div>
      <p role="status" className="blocks-status">{said}</p>
    </div>
  )
}
