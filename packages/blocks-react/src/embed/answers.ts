import { useEffect, useRef, useState } from 'react'
import type { BlockEditorHost, HostEmbed } from '../types'

/** What the app says about addresses. The block, its toolbar and its settings ask for each only once. */
export interface Answers {
  /** What the app said before. */
  known(url: string): HostEmbed | undefined
  /** The classes for the shape that somebody took from an address, for when they want them back without an answer. */
  readonly shapes: Map<string, string>
  /** `null` when the app knows nothing about it, has nothing to show, or answers no such questions. */
  ask(url: string, host: BlockEditorHost, signal: AbortSignal): Promise<HostEmbed | null>
}

export function answers(): Answers {
  const all = new Map<string, HostEmbed>()
  return {
    known: (url) => all.get(url),
    shapes: new Map(),
    async ask(url, host, signal) {
      const found = all.get(url) ?? await host.previewEmbed?.(url, { signal }) ?? null
      if (!found?.html.trim()) return null
      all.set(url, found)
      return found
    },
  }
}

export interface Answer {
  /** `none` when nobody is asked, and `unknown` when the app knows nothing about the address. */
  readonly kind: 'none' | 'waiting' | 'shown' | 'unknown' | 'failed'
  readonly html: string
}

const NONE: Answer = { kind: 'none', html: '' }

/** What the page will show for an address. `again` looks once more. */
export function useAnswer({ ask }: Answers, url: string, host: BlockEditorHost, isPreviewable: boolean): Answer & { again(): void } {
  const latest = useRef(host)
  latest.current = host
  const canAsk = isPreviewable && host.previewEmbed !== undefined && /^https?:\/\//i.test(url)
  const [turn, setTurn] = useState(0)
  const [answer, setAnswer] = useState<Answer>({ kind: 'waiting', html: '' })
  useEffect(() => {
    if (!canAsk) return
    const stop = new AbortController()
    setAnswer({ kind: 'waiting', html: '' })
    ask(url, latest.current, stop.signal).then(
      (found) => { if (!stop.signal.aborted) setAnswer(found ? { kind: 'shown', html: found.html } : { kind: 'unknown', html: '' }) },
      () => { if (!stop.signal.aborted) setAnswer({ kind: 'failed', html: '' }) },
    )
    return () => stop.abort()
  }, [ask, canAsk, url, turn])
  return { ...(canAsk ? answer : NONE), again: () => setTurn((now) => now + 1) }
}
