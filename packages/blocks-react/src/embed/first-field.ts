import { useEffect, type KeyboardEvent, type RefObject } from 'react'
import { chosenBlocks, hasWholeBlocks, selectBlocks } from '../editing/block-selection'
import { change } from '../editing/history'
import type { BlockViewProps } from '../types'

type Place = Pick<BlockViewProps, 'editor' | 'position'>

/** Selects the block as a whole and gives the focus back to the text, before the field that has it goes away. */
export function selectHere({ editor, position }: Place): void {
  const at = position()
  if (at === undefined) return
  change(editor, (tr) => selectBlocks(tr, at, at + (tr.doc.nodeAt(at)?.nodeSize ?? 0)))
  editor.view.focus()
}

/**
 * Puts the focus into the field of a block that is still empty, when somebody adds the block or goes into it with the
 * keys. The answer is for the keys in the field: Escape selects the block.
 */
export function useFirstField(field: RefObject<HTMLElement | null>, place: Place, isEmpty: boolean) {
  const { editor, position } = place
  useEffect(() => {
    if (!isEmpty) return
    // After the list of blocks, which gives the focus back to the text.
    const enter = (isNew: boolean) => setTimeout(() => {
      const at = position()
      if (editor.isDestroyed || at === undefined || !editor.view.hasFocus()) return
      const { selection } = editor.state
      if (chosenBlocks(selection).start === at && (isNew || !hasWholeBlocks(selection))) field.current?.focus()
    })
    const follow = () => { enter(false) }
    enter(true)
    editor.on('selectionUpdate', follow)
    return () => { editor.off('selectionUpdate', follow) }
  }, [editor, isEmpty])

  return (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    selectHere(place)
  }
}
