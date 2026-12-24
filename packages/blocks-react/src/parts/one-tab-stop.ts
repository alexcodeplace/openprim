import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'

export interface OneTabStop {
  readonly ref: RefObject<HTMLDivElement | null>
  onFocus(event: FocusEvent): void
  onKeyDown(event: KeyboardEvent): void
}

/** A toolbar is one stop for the Tab key. Arrow keys, Home and End move inside, and Escape calls `leave`. In a list, up and down move. */
export function useOneTabStop(leave: () => void, isList = false): OneTabStop {
  const toolbar = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLElement | null>(null)
  const tools = () => [...(toolbar.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? [])]
  const mark = () => {
    const all = tools()
    if (!current.current || !all.includes(current.current)) current.current = all[0] ?? null
    for (const tool of all) tool.tabIndex = tool === current.current ? 0 : -1
  }
  // After every render, because buttons come and go with the place of the cursor.
  useLayoutEffect(mark)

  // Dialogs and menus opened from here report to this toolbar in React, but do not stand in it.
  const isTool = (target: EventTarget): target is HTMLElement => target instanceof HTMLElement && tools().includes(target)
  return {
    ref: toolbar,
    onFocus({ target }) {
      if (!isTool(target)) return
      current.current = target
      mark()
    },
    onKeyDown(event) {
      const { target } = event
      if (!isTool(target)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        leave()
        return
      }
      const all = tools()
      const at = all.indexOf(target)
      const isRtl = getComputedStyle(target).direction === 'rtl'
      const [forward, back] = isList ? ['ArrowDown', 'ArrowUp'] : isRtl ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft']
      const next = { [forward as string]: (at + 1) % all.length, [back as string]: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key]
      // In a text field these keys move the cursor.
      if (next === undefined || (target instanceof HTMLInputElement && !/^(?:button|checkbox|color|radio)$/.test(target.type))) return
      event.preventDefault()
      all[next]!.focus()
    },
  }
}
