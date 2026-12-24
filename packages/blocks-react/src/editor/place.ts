import type { Editor } from '@tiptap/core'

/** Where a block is drawn, measured from `root`. `null` when it is not on the page. */
export function placeOf(editor: Editor, position: number, root: Element): { readonly top: number; readonly start: number; readonly height: number } | null {
  const dom = editor.view.nodeDOM(position)
  if (!(dom instanceof HTMLElement)) return null
  // The box of React around a block has no size of its own when its view floats.
  const box = dom.getBoundingClientRect()
  const outer = root.getBoundingClientRect()
  const isRtl = getComputedStyle(root).direction === 'rtl'
  return { top: box.top - outer.top, start: isRtl ? outer.right - box.right : box.left - outer.left, height: box.height }
}
