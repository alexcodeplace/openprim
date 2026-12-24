import { readBlocks, writeBlocks, type Block, type Support } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useShell, type Shell } from '../editor/shell'
import type { BlockViewProps } from '../types'

type Place = Pick<BlockViewProps, 'editor' | 'position'>

/** What the editor draws around a preview. On the preview it would count twice. */
const DRAWN: { readonly [support in Support]?: readonly string[] } = {
  align: ['align'],
  textAlign: ['textAlign'],
  anchor: ['anchor'],
  className: ['className'],
  color: ['textColor', 'backgroundColor', 'gradient'],
  typography: ['fontSize', 'fontFamily'],
  border: ['borderColor'],
}

function nodeAt({ editor, position }: Place): { readonly at: number; readonly node: DocumentNode } | null {
  const { doc } = editor.state
  const at = position()
  const node = at === undefined || at > doc.content.size ? null : doc.nodeAt(at)
  return at === undefined || !node ? null : { at, node }
}

/** The blocks around a place, the outermost first, without what is in them. */
function blocksAround({ texts }: Shell, place: Place): Block[] {
  const found = nodeAt(place)
  if (!found) return []
  const $at = place.editor.state.doc.resolve(found.at)
  return Array.from({ length: $at.depth + 1 }, (_, depth) => $at.node(depth))
    .filter((node) => texts.of(node) !== undefined)
    .map((node) => ({ name: texts.nameOf(node), attributes: texts.toBlock(node).attributes, parts: [], children: [] }))
}

function blockHere({ texts }: Shell, place: Place): Block | null {
  const node = nodeAt(place)?.node
  const type = node && texts.of(node)?.type
  if (!node || !type) return null
  const { name, attributes, parts, children } = texts.toBlock(node)
  const drawn = new Set(['style', ...type.supports.flatMap((support) => DRAWN[support] ?? [])])
  return { name, attributes: Object.fromEntries(Object.entries(attributes).filter(([key]) => !drawn.has(key))), parts, children }
}

/** What `read` says about the text, read again after each change of it. As JSON, because the same answer must not draw again. */
function useNow<Value>({ editor }: Place, read: () => Value): string {
  const now = () => JSON.stringify(read())
  return useSyncExternalStore((change) => {
    editor.on('transaction', change)
    return () => { editor.off('transaction', change) }
  }, now, now)
}

/** The blocks that a block stands in, the outermost first, without what is in them. */
export function useAround(place: Place): readonly Block[] {
  const shell = useShell()
  return JSON.parse(useNow(place, () => blocksAround(shell, place))) as readonly Block[]
}

export interface PreviewState {
  /** `none` when the app gives no previews. */
  readonly kind: 'none' | 'waiting' | 'shown' | 'failed'
  /** The last answer, also while the next one is on its way. */
  readonly html: string
  ask(): void
}

/** What the app says the page will show for this block. It is asked again when the block or one around it has other settings. */
export function usePreview(place: Place): PreviewState {
  const shell = useShell()
  const { previewBlock } = shell.host
  // An app can make this function in every render, and that is no reason to ask again.
  const latest = useRef(previewBlock)
  latest.current = previewBlock
  const canAsk = previewBlock !== undefined
  const asked = useNow(place, () => {
    const block = blockHere(shell, place)
    // As text, because JSON cannot write thousands of blocks in each other.
    return { block: block && { ...block, children: writeBlocks(block.children) }, around: blocksAround(shell, place) }
  })
  const [turn, setTurn] = useState(0)
  const [answer, setAnswer] = useState<Pick<PreviewState, 'kind' | 'html'>>({ kind: 'waiting', html: '' })

  useEffect(() => {
    const { block, around } = JSON.parse(asked) as { block: Omit<Block, 'children'> & { children: string } | null; around: Block[] }
    if (!canAsk || !block || !latest.current) return
    const stop = new AbortController()
    setAnswer(({ html }) => ({ kind: 'waiting', html }))
    latest.current({ ...block, children: readBlocks(block.children) }, { signal: stop.signal, around }).then(
      (html) => { if (!stop.signal.aborted) setAnswer({ kind: 'shown', html }) },
      () => { if (!stop.signal.aborted) setAnswer({ kind: 'failed', html: '' }) },
    )
    return () => stop.abort()
  }, [canAsk, asked, turn])

  return { ...(canAsk ? answer : { kind: 'none', html: '' }), ask: () => setTurn((now) => now + 1) }
}

/** Nothing in a preview can be used: a link would leave the editor. React 18 and 19 write this attribute in different ways. */
export const makeInert = (element: HTMLElement | null): void => { element?.setAttribute('inert', '') }

/** A block as the page will show it. The app says that its HTML is clean. */
export function Preview({ title, view }: { readonly title: string; readonly view: Place }) {
  const { words } = useShell()
  const { kind, html, ask } = usePreview(view)
  const isBusy = kind === 'waiting'
  if (html.trim()) {
    return (
      <div aria-busy={isBusy}>
        <span className="blocks-hidden">{title}</span>
        <div ref={makeInert} className="blocks-preview" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    )
  }
  return (
    <div className="blocks-preview-note" aria-busy={isBusy}>
      <strong>{title}</strong>
      {kind === 'shown' ? <span>{words.previewEmpty}</span> : null}
      {kind === 'failed' ? (
        <>
          <span>{words.previewFailed}</span>
          <button type="button" className="blocks-preview-again" onClick={ask}>{words.previewAgain}</button>
        </>
      ) : null}
    </div>
  )
}
