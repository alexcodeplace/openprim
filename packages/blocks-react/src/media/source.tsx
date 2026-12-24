import { Button } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { useEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from 'react'
import { isField } from '../document/names'
import { chosenBlocks } from '../editing/block-selection'
import { useShell } from '../parts'
import type { BlockViewProps } from '../types'
import { backToBlock, type Picked } from './files'
import type { MediaBlockTexts } from './texts'
import { findUpload, useUpload, type Spot } from './uploads'
import { Ways, type WaysProps } from './ways'

const ASKED = 'blocks-choose-file'

/** Opens the choice of a file in the selected block, and puts the focus there. The button for it stands in the toolbar. */
export function openSource(editor: Editor, name: string): void {
  const shown = editor.view.nodeDOM(chosenBlocks(editor.state.selection).start)
  // Its own stands before those of the blocks in it.
  const source = shown instanceof HTMLElement ? shown.querySelector(`[data-source="${name}"]`) : null
  source?.dispatchEvent(new CustomEvent(ASKED))
}

/** Hears that button in the element with the name of the block. */
export function useAsked(box: RefObject<HTMLElement | null>, act: () => void): void {
  const latest = useRef(act)
  latest.current = act
  useEffect(() => {
    const asked = () => latest.current()
    const element = box.current
    element?.addEventListener(ASKED, asked)
    return () => element?.removeEventListener(ASKED, asked)
  }, [box])
}

export interface MediaSourceProps extends Pick<WaysProps, 'kinds' | 'multiple' | 'hasAddress'> {
  readonly view: Pick<BlockViewProps, 'editor' | 'position' | 'readOnly'>
  /** The name of the block. */
  readonly name: string
  readonly words: MediaBlockTexts
  readonly title: string
  readonly icon: ComponentType
  /** There is nothing yet, so the choice is always open. */
  readonly isEmpty: boolean
  /** Files are added to those that are there. */
  readonly isAdding?: boolean
  /** `at` is where the block stands by then. */
  onPick(files: readonly Picked[], at: number): void
  /** Takes the file away again. */
  onReset?(): void
  /** More buttons beside the ways to a file. `finish` does something, and closes the choice. */
  ways?(finish: (act: () => void) => void): ReactNode
  /** What the block shows. */
  readonly children?: ReactNode
}

/** What a block shows of its file, and the choice of another one. */
export function MediaSource({ view, name, words, title, icon: Icon, isEmpty, isAdding = false, kinds, multiple, hasAddress, onPick, onReset, ways, children }: MediaSourceProps) {
  const { words: common } = useShell()
  const { editor, position, readOnly } = view
  const spot: Spot = { editor, position, slot: 'source' }
  const upload = useUpload(spot)
  const [isOpen, setOpen] = useState(false)
  const [asked, setAsked] = useState(0)
  const box = useRef<HTMLDivElement>(null)

  useAsked(box, () => {
    setOpen(true)
    setAsked((now) => now + 1)
  })
  useEffect(() => {
    if (asked > 0) box.current?.querySelector<HTMLElement>('.blocks-source button')?.focus()
  }, [asked])

  // A new block gets the cursor in its caption, but there is none to see before there is a file.
  useEffect(() => {
    const { selection, doc } = editor.state
    const { $from } = selection
    if (!isEmpty || readOnly || !selection.empty || !isField($from.parent) || $from.parent.content.size > 0) return
    if ($from.before($from.depth - 1) === position()) editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, $from.before($from.depth - 1))))
  }, [])

  const finish = (act: () => void, isAsked = true) => {
    // Somebody who works elsewhere by now stays there.
    const isHere = isAsked || (box.current?.contains(document.activeElement) ?? false)
    findUpload(spot)?.stop()
    act()
    setOpen(false)
    if (isHere) backToBlock({ editor, position })
  }
  const close = () => {
    upload?.stop()
    setOpen(false)
    backToBlock({ editor, position })
  }

  return (
    <div ref={box} contentEditable={false} className="blocks-media" data-source={name}>
      {children}
      {readOnly || !(isEmpty || isOpen || upload) ? null : (
        <div
          role="group"
          aria-label={title}
          className="blocks-source"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            event.stopPropagation()
            close()
          }}
        >
          <p className="blocks-source-title"><Icon />{title}</p>
          <Ways
            words={words}
            spot={spot}
            kinds={kinds}
            {...(multiple === undefined ? {} : { multiple })}
            {...(hasAddress === undefined ? {} : { hasAddress })}
            onPick={(files, at, hasFailed) => {
              if (hasFailed) onPick(files, at)
              else finish(() => onPick(files, at), files[0]?.from === 'library')
            }}
          >
            {ways?.(finish)}
            {onReset && !isEmpty ? <Button size="sm" onClick={() => finish(onReset)}>{words.takeAway}</Button> : null}
            {isEmpty ? null : <Button size="sm" onClick={close}>{isAdding ? common.close : common.cancel}</Button>}
          </Ways>
        </div>
      )}
    </div>
  )
}
