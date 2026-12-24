import type { Editor } from '@tiptap/core'

/** The focus goes back to the text. Windows and menus say late that they are closed, and the editor can be gone by then. */
export function focusText(editor: Editor): void {
  if (!editor.isDestroyed) editor.view.focus()
}

/** For the `onCloseAutoFocus` of a window: the focus goes to the text, and not to what had it before. */
export const backToText = (editor: Editor) => (event: Event): void => {
  event.preventDefault()
  focusText(editor)
}
