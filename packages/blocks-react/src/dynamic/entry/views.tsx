import type { ComponentType } from 'react'
import { choiceOf } from '../../editor/titles'
import { Preview, textAt, useAround, useShell } from '../../parts'
import type { BlockViewProps } from '../../types'
import { NextChevronIcon, NextIcon, PreviousChevronIcon, PreviousIcon } from './icons'
import type { EntryBlockTexts } from './texts'

type Side = 'previous' | 'next'

/** A block that the page fills, by its name. */
export const previewView = (name: string): ComponentType<BlockViewProps> => function EntryPreview(view) {
  const { texts } = useShell()
  const known = texts.find(name)
  return <Preview title={known ? choiceOf(known, view.values).title : name} view={view} />
}

const ARROWS = {
  arrow: { previous: PreviousIcon, next: NextIcon },
  chevron: { previous: PreviousChevronIcon, next: NextChevronIcon },
} as const

function Arrow({ kind, side }: { readonly kind: string; readonly side: Side }) {
  if (kind !== 'arrow' && kind !== 'chevron') return null
  const Icon = ARROWS[kind][side]
  return <span contentEditable={false}><Icon /></span>
}

/** A link to another page. The block around it says whether it has an arrow. */
export const pageLinkView = (side: Side): ComponentType<BlockViewProps> => function PageLinkView(view) {
  const around = useAround(view).at(-1)?.attributes ?? {}
  const kind = textAt(around, 'paginationArrow')
  // Without an arrow there would be nothing to see.
  const hasWords = around.showLabel !== false || kind === '' || kind === 'none'
  return (
    <div className="blocks-entry-link">
      {side === 'previous' ? <Arrow kind={kind} side={side} /> : null}
      <div hidden={!hasWords}>{view.content}</div>
      {side === 'next' ? <Arrow kind={kind} side={side} /> : null}
    </div>
  )
}

/** The page puts the title of the other post behind the words. */
export const neighbourView = (words: EntryBlockTexts): ComponentType<BlockViewProps> => function NeighbourView({ values, content }) {
  const side = values.type === 'previous' ? 'previous' : 'next'
  const arrow = <Arrow kind={textAt(values, 'arrow')} side={side} />
  return (
    <div className="blocks-entry-link">
      {side === 'previous' ? arrow : null}
      <div>{content}</div>
      {values.showTitle === true ? <span contentEditable={false} className="blocks-entry-sample">{words.titleOfPost}</span> : null}
      {side === 'next' ? arrow : null}
    </div>
  )
}

/** As many numbers as the page shows when somebody is in the middle of the list. */
export const numbersView = (title: string): ComponentType<BlockViewProps> => function NumbersView({ values }) {
  const beside = typeof values.midSize === 'number' ? Math.min(5, Math.max(0, values.midSize)) : 2
  const open = beside + 3
  const numbers = Array.from({ length: 2 * beside + 1 }, (_, index) => open - beside + index)
  return (
    <div>
      <span className="blocks-hidden">{title}</span>
      <div className="blocks-entry-numbers" aria-hidden="true">
        <span>1</span>
        <span>…</span>
        {numbers.map((number) => (number === open ? <strong key={number}>{number}</strong> : <span key={number}>{number}</span>))}
        <span>…</span>
        <span>{open + beside + 2}</span>
      </div>
    </div>
  )
}
