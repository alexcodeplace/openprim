import type { Editor } from '@tiptap/core'
import { useEffect, useRef, useState } from 'react'
import { holdsBlocks } from '../document/names'
import { innerLockAt } from '../editing/locks'
import { useOneTabStop } from '../parts/one-tab-stop'
import * as actions from './actions'
import { choicesHere, firstChoices, remember, usePatterns } from './choices'
import { AddIcon } from './icons'
import { useEditorNow, useShell } from './shell'

interface Gap {
  /** Between two blocks, as a position in the text. */
  readonly position: number
  readonly top: number
}

/** The place between two blocks that stand below each other, under the mouse. */
function gapAt(editor: Editor, { target, clientY }: MouseEvent, page: Element): Gap | null {
  const { view, state } = editor
  if (!(target instanceof Element) || !view.dom.contains(target)) return null
  const $inside = state.doc.resolve(target === view.dom ? 0 : view.posAtDOM(target, 0))
  if (!holdsBlocks($inside.parent) || innerLockAt($inside) !== false) return null
  let position = $inside.start()
  for (const block of $inside.parent.children) {
    const next = position + block.nodeSize
    const [above, below] = [view.nodeDOM(position), next < $inside.end() ? view.nodeDOM(next) : null]
    if (above instanceof HTMLElement && below instanceof HTMLElement) {
      const [from, to] = [above.getBoundingClientRect().bottom, below.getBoundingClientRect().top]
      if (from < to && clientY >= from && clientY <= to) return { position: next, top: (from + to) / 2 - page.getBoundingClientRect().top }
    }
    position = next
  }
  return null
}

const COUNT = 6

/** A "+" between two blocks, for the mouse. The keys have "before" and "after" for it. */
export function GapAdder({ editor, onAll }: { editor: Editor; onAll(position: number): void }) {
  const { words } = useShell()
  const { doc } = useEditorNow(editor)
  const button = useRef<HTMLButtonElement>(null)
  const [gap, setGap] = useState<Gap | null>(null)
  const [isOpen, setOpen] = useState(false)

  useEffect(() => {
    const page = button.current?.parentElement
    if (!page || isOpen) return
    let frame = 0
    const over = (event: MouseEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!editor.isDestroyed && !button.current?.contains(event.target as Node)) setGap(gapAt(editor, event, page))
      })
    }
    const leave = () => {
      cancelAnimationFrame(frame)
      setGap(null)
    }
    page.addEventListener('mousemove', over)
    page.addEventListener('mouseleave', leave)
    return () => {
      cancelAnimationFrame(frame)
      page.removeEventListener('mousemove', over)
      page.removeEventListener('mouseleave', leave)
    }
  }, [editor, isOpen])
  // After a change the place can be another one.
  useEffect(() => {
    setGap(null)
    setOpen(false)
  }, [doc])

  return (
    <>
      <button
        ref={button}
        type="button"
        className="blocks-gap"
        tabIndex={-1}
        aria-hidden="true"
        title={words.addBetween}
        style={gap ? { insetBlockStart: gap.top } : { visibility: 'hidden' }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!isOpen)}
      >
        <AddIcon />
      </button>
      {gap && isOpen ? <GapList editor={editor} gap={gap} onAll={onAll} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function GapList({ editor, gap, onAll, onClose }: { editor: Editor; gap: Gap; onAll(position: number): void; onClose(): void }) {
  const shell = useShell()
  const { words, host } = shell
  const patterns = usePatterns(host)
  const box = useRef<HTMLDivElement>(null)
  const leave = () => {
    onClose()
    editor.view.focus()
  }
  const stop = useOneTabStop(leave, true)
  useEffect(() => {
    stop.ref.current?.querySelector('button')?.focus()
    const press = ({ target }: Event) => { if (target instanceof Node && !box.current?.contains(target)) onClose() }
    document.addEventListener('pointerdown', press)
    return () => document.removeEventListener('pointerdown', press)
  // Only when it opens.
  }, [])

  return (
    <div ref={box} role="dialog" aria-label={words.addBetween} className="blocks-list blocks-gap-list" style={{ insetBlockStart: gap.top }}>
      <div {...stop}>
        {firstChoices(choicesHere(editor, shell, patterns, gap.position), COUNT).map((choice) => (
          <button
            key={choice.key}
            type="button"
            className="blocks-choice"
            onClick={() => {
              remember(choice)
              actions.insert(editor, shell, choice.make(), { at: gap.position })
              leave()
            }}
          >
            <choice.icon />
            <span>{choice.title}</span>
          </button>
        ))}
        <button
          type="button"
          className="blocks-choice"
          onClick={() => {
            onClose()
            onAll(gap.position)
          }}
        >
          <AddIcon />
          <span>{words.allBlocks}</span>
        </button>
      </div>
    </div>
  )
}
