import { cn, Tabs, TabsContent, TabsList, TabsTrigger } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { BlockDocument } from '../document/block-document'
import { isChildren } from '../document/names'
import { chosenBlocks, enterBlock } from '../editing/block-selection'
import { dropBlocks } from '../editing/clipboard'
import { change } from '../editing/history'
import { lockAt } from '../editing/locks'
import { useOneTabStop } from '../parts/one-tab-stop'
import * as actions from './actions'
import { ClosedIcon, HiddenIcon, OpenIcon } from './icons'
import { blockKeyHandler } from './keys'
import { useEditorNow, useShell } from './shell'
import { isHidden, ownName, titleOf } from './titles'

interface Line {
  readonly key: unknown
  readonly node: DocumentNode
  readonly position: number
  readonly level: number
  /** Its place among the blocks beside it, from 1. */
  readonly place: number
  readonly total: number
  readonly parent: Line | null
  readonly hasChildren: boolean
}

/** Stays the same while somebody writes in the block. */
const keyOf = (node: DocumentNode): unknown => node.attrs.origin ?? node.attrs

/** The lines that are shown. The ones in a block come after it, when it is open. */
function linesIn(holder: DocumentNode, start: number, open: ReadonlySet<unknown> | 'all', parent: Line | null = null): Line[] {
  const lines: Line[] = []
  holder.forEach((node, offset, index) => {
    const position = start + offset
    const key = keyOf(node)
    const at = node.children.findIndex((part) => isChildren(part) && part.childCount > 0)
    const line: Line = { key, node, position, level: (parent?.level ?? 0) + 1, place: index + 1, total: holder.childCount, parent, hasChildren: at >= 0 }
    lines.push(line)
    if (at < 0 || (open !== 'all' && !open.has(key))) return
    const before = node.children.slice(0, at).reduce((size, part) => size + part.nodeSize, 0)
    lines.push(...linesIn(node.child(at), position + 1 + before + 1, open, line))
  })
  return lines
}

/** The blocks around a position, by the keys of their lines. */
function keysAround({ doc, selection }: EditorState): unknown[] {
  const $start = doc.resolve(chosenBlocks(selection).start)
  return Array.from({ length: $start.depth }, (_, index) => $start.node(index + 1)).filter((node) => 'origin' in node.attrs).map(keyOf)
}

const EXCERPT = 40

/** All blocks as lines that open and close. Moving in it does not change what is selected in the text. */
function BlockLines({ editor }: { editor: Editor }) {
  const shell = useShell()
  const { texts, words, dir } = shell
  const state = useEditorNow(editor)
  const { doc, selection } = state
  const { start, end } = chosenBlocks(selection)
  const [open, setOpen] = useState<ReadonlySet<unknown>>(() => new Set(keysAround(state)))
  const lines = useMemo(() => linesIn(doc, 0, open), [doc, open])
  const isChosen = ({ position }: Line) => position >= start && position < end
  const chosen = lines.findIndex(isChosen)
  const [active, setActive] = useState(chosen)
  const current = Math.min(active < 0 ? Math.max(chosen, 0) : active, lines.length - 1)
  const box = useRef<HTMLDivElement>(null)
  /** Where a selection with Shift began. */
  const anchor = useRef<number | null>(null)
  /** Set when the focus has to go to the current line with the next render. */
  const wantsFocus = useRef(true)
  const [target, setTarget] = useState<{ readonly index: number; readonly isBelow: boolean } | null>(null)

  // The selected block is always to be seen.
  useEffect(() => {
    const around = keysAround(editor.state)
    setOpen((now) => (around.every((key) => now.has(key)) ? now : new Set([...now, ...around])))
    // Somebody who moves in the list stays where the focus is.
    if (!box.current?.contains(document.activeElement)) setActive(-1)
  }, [editor, start])
  useLayoutEffect(() => {
    if (!wantsFocus.current) return
    wantsFocus.current = false
    box.current?.querySelector<HTMLElement>('[role="row"][tabindex="0"]')?.focus()
  })

  const goTo = (index: number) => {
    wantsFocus.current = true
    setActive(Math.max(0, Math.min(index, lines.length - 1)))
  }
  const toggle = ({ key }: Line, isOpen: boolean) => setOpen((now) => new Set(isOpen ? [...now, key] : [...now].filter((one) => one !== key)))
  const enter = (line: Line) => {
    actions.selectAt(editor, shell, line.position)
    editor.view.focus()
  }

  const press = (event: KeyboardEvent) => {
    const line = lines[current]
    if (!line || !(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'row') return
    const isDone = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    /** What a key does is about this line, unless it is one of several selected ones. */
    const choose = () => { if (!isChosen(line)) actions.selectAt(editor, shell, line.position) }
    const isOpen = line.hasChildren && open.has(line.key)
    const [forward, back] = dir === 'rtl' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft']
    const { key } = event
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyL') {
      const kept = new Set<unknown>()
      for (let one: Line | null = line.parent; one; one = one.parent) kept.add(one.key)
      setOpen(kept)
      goTo(linesIn(doc, 0, kept).findIndex(({ position }) => position === line.position))
      return isDone()
    }
    if (event.altKey || event.ctrlKey || event.metaKey) {
      if (blockKeyHandler(editor, shell, choose)(event.nativeEvent)) {
        // The line goes where its block went.
        wantsFocus.current = !/^[rh]$/i.test(key)
        setActive(-1)
        isDone()
      }
      return
    }
    if (event.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp')) {
      const by = key === 'ArrowDown' ? 1 : -1
      let index = current + by
      while (lines[index] && lines[index]!.level > line.level) index += by
      const next = lines[index]
      if (next && next.parent?.position === line.parent?.position) {
        if (anchor.current === null || !isChosen(line)) anchor.current = line.position
        actions.selectFrom(editor, shell, anchor.current, next.position)
        goTo(index)
      }
      return isDone()
    }
    if (key !== 'Shift') anchor.current = null
    if (key === 'ArrowDown') goTo(current + 1)
    else if (key === 'ArrowUp') goTo(current - 1)
    else if (key === 'Home') goTo(0)
    else if (key === 'End') goTo(lines.length - 1)
    else if (key === forward) {
      if (isOpen) goTo(current + 1)
      else if (line.hasChildren) toggle(line, true)
    } else if (key === back) {
      if (isOpen) toggle(line, false)
      else if (line.parent) goTo(lines.findIndex(({ position }) => position === line.parent!.position))
    } else if (key === 'Enter' || key === ' ') enter(line)
    else if (key === 'Delete' || key === 'Backspace') {
      choose()
      actions.remove(editor, shell)
      goTo(current)
    } else if (key === 'Escape') editor.view.focus()
    else return
    isDone()
  }

  const dragOver = (event: DragEvent, index: number) => {
    if (!editor.view.dragging) return
    event.preventDefault()
    const { top, height } = event.currentTarget.getBoundingClientRect()
    const isBelow = event.clientY > top + height / 2
    setTarget((now) => (now?.index === index && now.isBelow === isBelow ? now : { index, isBelow }))
  }
  const drop = (event: DragEvent, line: Line) => {
    if (!editor.view.dragging || !target) return
    event.preventDefault()
    editor.view.dragging = null
    setTarget(null)
    const below = lines[target.index + 1]
    // Under an open block comes the first one in it.
    const position = !target.isBelow ? line.position : below?.parent?.position === line.position ? below.position : line.position + line.node.nodeSize
    if (!change(editor, (tr) => dropBlocks(tr, texts, position, false))) actions.sayWhyStuck(shell, editor.state.selection)
  }

  if (texts.isEmpty(doc)) return <p className="blocks-none">{words.overviewEmpty}</p>
  return (
    <div ref={box} role="treegrid" aria-label={words.overview} aria-multiselectable="true" className="blocks-overview" onDragLeave={() => setTarget(null)}>
      {lines.map((line, index) => {
        const { node, position, level, place, total, hasChildren } = line
        const text = node.firstChild?.inlineContent ? node.firstChild.textContent.trim() : ''
        const name = ownName(node, texts) || titleOf(node, texts, words)
        const isOpen = open.has(line.key)
        const lock = lockAt(doc, position)
        const marks = [isHidden(node, texts) ? words.hidden : '', lock.move || lock.remove ? words.isLocked : ''].filter(Boolean)
        return (
          <div
            key={position}
            role="row"
            tabIndex={index === current ? 0 : -1}
            aria-level={level}
            aria-posinset={place}
            aria-setsize={total}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-selected={isChosen(line)}
            aria-label={[words.overviewLine(name, place, total, level), ...marks].join(', ')}
            data-drop={target?.index === index ? (target.isBelow ? 'below' : 'above') : undefined}
            style={{ paddingInlineStart: `${level - 1}rem` }}
            draggable
            onFocus={(event) => { if (event.target === event.currentTarget) setActive(index) }}
            onKeyDown={press}
            onClick={(event) => {
              // The arrow keys open and close a line, too.
              if (line.hasChildren && event.target instanceof Element && event.target.closest('.blocks-overview-arrow')) return toggle(line, !isOpen)
              if (!event.shiftKey || line.position === start || !doc.resolve(start).sameParent(doc.resolve(position))) return enter(line)
              actions.selectFrom(editor, shell, start, position)
            }}
            onDragStart={(event) => {
              if (!isChosen(line)) actions.selectAt(editor, shell, position)
              const { view } = editor
              event.dataTransfer.setData('text/plain', name)
              event.dataTransfer.effectAllowed = 'move'
              view.dragging = { slice: view.state.selection.content(), move: true }
            }}
            onDragEnd={() => {
              editor.view.dragging = null
              setTarget(null)
            }}
            onDragOver={(event) => dragOver(event, index)}
            onDrop={(event) => drop(event, line)}
          >
            <span role="gridcell" className="blocks-overview-line">
              <span
                aria-hidden="true"
                title={hasChildren ? (isOpen ? words.closeLine : words.openLine)(name) : undefined}
                className={cn('blocks-overview-arrow', isOpen && 'blocks-overview-open')}
              >
                {hasChildren ? <OpenIcon /> : null}
              </span>
              <span className="blocks-overview-name">{name}</span>
              {text ? <span className="blocks-overview-text">{text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text}</span> : null}
              {isHidden(node, texts) ? <HiddenIcon /> : null}
              {lock.move || lock.remove ? <ClosedIcon /> : null}
            </span>
          </div>
        )
      })}
    </div>
  )
}

const HEADING = 'core/heading'
/** How many words somebody reads in a minute. */
const PACE = 200
const wordsIn = (doc: DocumentNode): number => doc.textBetween(0, doc.content.size, ' ', ' ').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0

const headingsIn = (doc: DocumentNode, texts: BlockDocument): Line[] => linesIn(doc, 0, 'all').filter(({ node }) => texts.nameOf(node) === HEADING && texts.of(node))

/** The headings of the text, and how long it is. */
function Outline({ editor }: { editor: Editor }) {
  const { texts, words } = useShell()
  const { doc } = useEditorNow(editor)
  const stop = useOneTabStop(() => editor.view.focus(), true)
  const headings = headingsIn(doc, texts)
  const count = wordsIn(doc)
  return (
    <div {...stop}>
      <p className="blocks-panel-title">{words.wordCount(count)} · {words.readingTime(Math.ceil(count / PACE))}</p>
      {headings.length === 0 ? <p className="blocks-none">{words.noHeadings}</p> : (
        <ol className="blocks-outline">
          {headings.map(({ node, position }) => {
            const level = Number(texts.valuesOf(node).level)
            return (
              <li key={position} style={{ paddingInlineStart: `${Math.max(0, level - 1)}rem` }}>
                <button
                  type="button"
                  onClick={() => {
                    change(editor, (tr) => enterBlock(tr, position))
                    editor.view.focus()
                  }}
                >
                  <span className="blocks-overview-text">{words.headingLevel(level)}</span>
                  <span>{node.textContent.trim() || words.emptyHeading}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

export function Overview({ editor }: { editor: Editor }) {
  const { words } = useShell()
  return (
    <Tabs defaultValue="blocks">
      <TabsList aria-label={words.overview}>
        <TabsTrigger value="blocks">{words.blocks}</TabsTrigger>
        <TabsTrigger value="outline">{words.outline}</TabsTrigger>
      </TabsList>
      <TabsContent value="blocks" tabIndex={-1}><BlockLines editor={editor} /></TabsContent>
      <TabsContent value="outline" tabIndex={-1}><Outline editor={editor} /></TabsContent>
    </Tabs>
  )
}
