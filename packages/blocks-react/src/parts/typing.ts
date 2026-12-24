import { useEffect, useRef, useState } from 'react'
import { asTyping, type TypingField } from '../editing/history'

export interface Typing {
  /** What stands in the field. */
  readonly shown: string
  /** Whether that is what somebody typed, and not what is saved. */
  readonly isTyping: boolean
  /** Somebody typed this. */
  type(next: string): void
  /** Saves something because of a letter. All letters until a pause are one undo step. `isShown`: it is what stands in the field. */
  save(run: () => void, isShown?: boolean): void
  /** Somebody is done. The field shows what is saved. */
  end(): void
}

/**
 * For a field that saves with every letter. What somebody types stays as it is until they are done, also when it is saved
 * in another way, such as without spaces at the end. A value from elsewhere takes its place, as after undo.
 */
export function useTyping(value: string): Typing {
  const [typed, setTyped] = useState<string | null>(null)
  /** The next new value is the answer to a letter. */
  const isOwn = useRef(false)
  // A block is drawn again only a moment after a change, so undo says itself that the letters are gone.
  const start = (): TypingField => ({
    onUndo() {
      setTyped(null)
      isOwn.current = false
    },
  })
  const field = useRef(start())
  useEffect(() => {
    if (!isOwn.current) setTyped(null)
    isOwn.current = false
  }, [value])
  return {
    shown: typed ?? value,
    isTyping: typed !== null,
    type: setTyped,
    save(run, isShown = true) {
      isOwn.current = isShown
      if (!asTyping(field.current, run)) isOwn.current = false
    },
    end() {
      setTyped(null)
      isOwn.current = false
      field.current = start()
    },
  }
}
