import type { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { useEffect, useRef, useState } from 'react'
import { isBlock } from '../document/names'
import { copied } from '../editing/clipboard'
import { chosenBlocks, hasWholeBlocks } from '../editing/block-selection'
import * as actions from './actions'
import { GripIcon } from './icons'
import { selectTo } from './keys'
import { placeOf } from './place'
import { useEditorNow, useShell } from './shell'

/** The block under the mouse, by its position in the text. */
function blockAt(editor: Editor, event: MouseEvent): number | null {
  const { view, state } = editor
  const target = event.target instanceof Element && view.dom.contains(event.target) ? event.target : null
  if (!target || target === view.dom) return null
  const $at = state.doc.resolve(Math.min(view.posAtDOM(target, 0), state.doc.content.size))
  if ($at.nodeAfter && isBlock($at.nodeAfter) && view.nodeDOM($at.pos) === target) return $at.pos
  for (let depth = $at.depth; depth > 0; depth -= 1) if (isBlock($at.node(depth))) return $at.before(depth)
  return $at.nodeAfter && isBlock($at.nodeAfter) ? $at.pos : null
}

/** Beside the block under the mouse: drags it, or selects it. */
export function LineHandle({ editor }: { editor: Editor }) {
  const shell = useShell()
  const { texts, words } = shell
  const state = useEditorNow(editor)
  const handle = useRef<HTMLButtonElement>(null)
  const [hovered, setHovered] = useState<{ position: number; top: number; start: number } | null>(null)

  useEffect(() => {
    const page = handle.current?.parentElement
    if (!page) return
    let frame = 0
    const over = (event: MouseEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // On the way to the handle the mouse leaves the block.
        if (editor.isDestroyed || handle.current?.contains(event.target as Node)) return
        const position = blockAt(editor, event)
        const place = position === null ? null : placeOf(editor, position, page)
        if (position !== null && place) setHovered({ position, top: place.top, start: place.start })
      })
    }
    const leave = () => {
      cancelAnimationFrame(frame)
      setHovered(null)
    }
    page.addEventListener('mousemove', over)
    page.addEventListener('mouseleave', leave)
    return () => {
      cancelAnimationFrame(frame)
      page.removeEventListener('mousemove', over)
      page.removeEventListener('mouseleave', leave)
    }
  }, [editor])
  // After a change the block may stand elsewhere.
  useEffect(() => setHovered(null), [state.doc])

  return (
    <button
      ref={handle}
      type="button"
      className="blocks-handle"
      // The keys and the tools at the block do the same, so this one is for the mouse only.
      tabIndex={-1}
      aria-hidden="true"
      title={words.drag}
      draggable
      style={hovered ? { insetBlockStart: hovered.top, insetInlineStart: hovered.start } : { visibility: 'hidden' }}
      onClick={(event) => {
        if (!hovered) return
        if (event.shiftKey) selectTo(editor, hovered.position)
        else actions.selectAt(editor, shell, hovered.position)
        editor.view.focus()
      }}
      onDragStart={(event) => {
        if (!hovered) return
        const { view } = editor
        const { start, end } = chosenBlocks(view.state.selection)
        // One of several selected blocks takes the others along.
        if (!hasWholeBlocks(view.state.selection) || hovered.position < start || hovered.position >= end) {
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, hovered.position)))
        }
        const content = copied(view.state, texts)
        if (!content) return
        event.dataTransfer.clearData()
        event.dataTransfer.setData('text/html', content.html)
        event.dataTransfer.setData('text/plain', content.text)
        event.dataTransfer.effectAllowed = 'copyMove'
        const picture = view.nodeDOM(hovered.position)
        if (picture instanceof HTMLElement) event.dataTransfer.setDragImage(picture, 0, 0)
        view.dragging = { slice: view.state.selection.content(), move: true }
      }}
      onDragEnd={() => { editor.view.dragging = null }}
    >
      <GripIcon />
    </button>
  )
}
