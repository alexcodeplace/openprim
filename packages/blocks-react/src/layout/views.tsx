import { NodeSelection } from '@tiptap/pm/state'
import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type PointerEvent } from 'react'
import { useEditorNow } from '../editor/shell'
import { enterBlock } from '../editing/block-selection'
import { change } from '../editing/history'
import { asStyle, shownSupports, textAt, TextSetting, useTyping } from '../parts'
import { asCss } from '../supports/values'
import type { BlockViewProps } from '../types'
import { TAB_LIST, writeIn, type Found } from './nodes'
import { isInRow, widthOf, withWidth } from './spacer'
import { labelsOf, nameTab, ON_TABS, showTab, shownTab, tabsAround, wordsOf } from './tabs'
import type { LayoutBlockTexts } from './texts'

type View = ComponentType<BlockViewProps>

export const SeparatorView: View = () => <hr />

const standsInRow = ({ editor, position }: Pick<BlockViewProps, 'editor' | 'position'>): boolean => {
  const at = position()
  return at !== undefined && at <= editor.state.doc.content.size && isInRow(editor.state.doc.resolve(at))
}

/** As in every slider: up and right is more. */
const STEPS: Readonly<Record<string, number>> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }

/** Empty space, with a handle at its edge that changes its size. */
export const spacerView = (words: LayoutBlockTexts): View => function SpacerView(props) {
  const { values, setValues, readOnly, editor } = props
  // What is around it can become a row, and that is no news about this block.
  useEditorNow(editor)
  const isWide = standsInRow(props)
  const saved = isWide ? widthOf(values) : textAt(values, 'height')
  const box = useRef<HTMLDivElement>(null)
  const [pulled, setPulled] = useState<number | null>(null)
  const from = useRef<{ at: number; size: number } | null>(null)
  const [drawn, setDrawn] = useState(0)
  const measure = () => {
    const outline = box.current?.getBoundingClientRect()
    return Math.round((isWide ? outline?.width : outline?.height) || Number.parseFloat(saved) || 0)
  }
  useEffect(() => setDrawn(measure()), [saved, isWide])
  const save = (size: number) => {
    const next = `${size}px`
    if (next !== saved) setValues(isWide ? withWidth(values, next) : { height: next })
  }
  const sizeAt = (event: PointerEvent) => {
    if (!from.current) return null
    const isRtl = getComputedStyle(editor.view.dom).direction === 'rtl'
    const way = isWide ? (event.clientX - from.current.at) * (isRtl ? -1 : 1) : event.clientY - from.current.at
    return Math.max(0, Math.round(from.current.size + way))
  }
  const size = pulled === null ? asCss(saved) : `${pulled}px`
  return (
    <div ref={box} className="blocks-spacer" data-wide={isWide || undefined} style={isWide ? { inlineSize: size || undefined } : { blockSize: size }}>
      {readOnly ? null : (
        <button
          type="button"
          role="slider"
          className="blocks-spacer-handle"
          aria-label={words.spacerHandle}
          aria-orientation={isWide ? 'horizontal' : 'vertical'}
          aria-valuemin={0}
          aria-valuemax={1000}
          aria-valuenow={pulled ?? drawn}
          aria-valuetext={pulled === null ? saved || '0' : `${pulled}px`}
          onKeyDown={(event) => {
            const step = STEPS[event.key]
            if (step === undefined) return
            event.preventDefault()
            save(Math.max(0, measure() + step * (event.shiftKey ? 10 : 1)))
          }}
          onPointerDown={(event) => {
            // The block itself must not start to move.
            event.preventDefault()
            event.currentTarget.focus()
            event.currentTarget.setPointerCapture?.(event.pointerId)
            from.current = { at: isWide ? event.clientX : event.clientY, size: measure() }
          }}
          onPointerMove={(event) => { const next = sizeAt(event); if (next !== null) setPulled(next) }}
          onPointerUp={(event) => {
            const next = sizeAt(event)
            from.current = null
            setPulled(null)
            if (next !== null) save(next)
          }}
          onPointerCancel={() => { from.current = null; setPulled(null) }}
        />
      )}
    </div>
  )
}

/** The place where lists of posts stop, with the words of the link that leads on. */
export const moreView = (words: LayoutBlockTexts): View => function MoreView({ values, setValues, readOnly, selected }) {
  const [isTyping, setTyping] = useState(false)
  const text = textAt(values, 'customText')
  return (
    <div className="blocks-cut" onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}>
      <span>{text || words.more}</span>
      {!readOnly && (selected || isTyping)
        ? <TextSetting label={words.moreText} hint={words.moreTextHint} value={text} onChange={(customText) => setValues({ customText: customText || undefined })} />
        : null}
    </div>
  )
}

export const pageBreakView = (words: LayoutBlockTexts): View => function PageBreakView() {
  return <div className="blocks-cut"><span>{words.pageBreak}</span></div>
}

interface TabNameProps {
  readonly label: string
  readonly look: CSSProperties
  readonly title: string
  readonly placeholder: string
  readonly isShown: boolean
  readonly readOnly: boolean
  onShow(): void
  onName(name: string): void
  /** Goes on to what the tab shows. */
  onEnter(): void
}

function TabName({ label, look, title, placeholder, isShown, readOnly, onShow, onName, onEnter }: TabNameProps) {
  const saved = wordsOf(label)
  const typing = useTyping(saved)
  return (
    <input
      type="text"
      className="blocks-tab"
      aria-label={title}
      aria-current={isShown || undefined}
      placeholder={placeholder}
      size={Math.max(6, (typing.shown || placeholder).length)}
      style={look}
      data-saves-letters=""
      value={typing.shown}
      readOnly={readOnly}
      onChange={(event) => {
        typing.type(event.target.value)
        const name = event.target.value.trim()
        if (name !== saved) typing.save(() => onName(name))
      }}
      onFocus={onShow}
      onBlur={typing.end}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'ArrowDown') return
        if (event.nativeEvent.isComposing) return
        event.preventDefault()
        typing.end()
        onEnter()
      }}
    />
  )
}

/** The names of the tabs. Each one is a field, and shows its tab while somebody is in it. */
export const tabListView = (words: LayoutBlockTexts): View => function TabListView({ values, editor, readOnly, position }) {
  const state = useEditorNow(editor)
  const list = (): Found | null => {
    const start = position()
    const node = start === undefined ? null : editor.state.doc.nodeAt(start)
    return start !== undefined && node?.type.name === TAB_LIST ? { node, start } : null
  }
  const own = list()
  const tabs = own && tabsAround(state.doc.resolve(own.start + 1))
  const shown = tabs ? shownTab(state, tabs) : 0
  const labels = labelsOf(values)
  const look = asStyle(shownSupports({ supports: ON_TABS }, values).styles)

  const show = (index: number) => {
    const now = list()
    const around = now && tabsAround(editor.state.doc.resolve(now.start + 1))
    if (!now || !around) return
    // The tools at the block are now those of the tabs. No scrolling, because the field is already in view.
    const { tr } = editor.state
    editor.view.dispatch(showTab(tr.setSelection(NodeSelection.create(tr.doc, now.start)), around.start, index))
  }
  const name = (index: number, words: string) => {
    const now = list()
    if (now) change(editor, (tr) => nameTab(tr, now, index, words))
  }
  const enter = (index: number) => {
    const now = list()
    const panel = now && tabsAround(editor.state.doc.resolve(now.start + 1))?.panels[index]
    if (!panel) return
    change(editor, (tr) => (readOnly ? enterBlock(tr, panel.start) : writeIn(tr, panel.start)))
    editor.view.focus()
  }

  return (
    <div role="group" aria-label={textAt(values, 'ariaLabel') || words.tabList} className="blocks-tabs">
      {labels.map((label, index) => (
        <TabName
          key={index}
          label={label}
          look={look}
          title={words.tabNameOf(index + 1, labels.length)}
          placeholder={words.tabName}
          isShown={index === shown}
          readOnly={readOnly}
          onShow={() => show(index)}
          onName={(next) => name(index, next)}
          onEnter={() => enter(index)}
        />
      ))}
    </div>
  )
}

/** Columns from before there were columns. Only their words are shown, and nothing changes them. */
export const TextColumnsView: View = ({ values }) => {
  const content = Array.isArray(values.content) ? values.content : []
  return <div className="blocks-text-columns">{content.map((text, index) => <p key={index}>{wordsOf(String(text))}</p>)}</div>
}
