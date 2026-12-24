import type { Editor } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { createContext, useContext, useSyncExternalStore } from 'react'
import type { BlockDocument } from '../document/block-document'
import type { BlockEditorTexts } from '../texts'
import type { BlockEditorHost, BlockEditorPresets } from '../types'

export type Panel = 'overview' | 'settings'

/** A window about one block, or about nothing in the text. */
export type EditorDialog =
  | { readonly kind: 'code' | 'lock' | 'rename' | 'hide' | 'compare'; readonly position: number }
  | { readonly kind: 'pattern' | 'shortcuts' }

/** What every part of the editor works with. */
export interface Shell {
  readonly texts: BlockDocument
  readonly words: BlockEditorTexts
  readonly host: BlockEditorHost
  readonly presets: Required<BlockEditorPresets>
  readonly readOnly: boolean
  readonly dir: 'ltr' | 'rtl'
  /** For screen readers. What is urgent does not wait for the end of a sentence. */
  say(message: string, isUrgent?: boolean): void
  /** Ends with the text that is open now, and with the editor. */
  signal(): AbortSignal
  /** Somebody writes. The tools at the block go out of the way until the mouse or a key asks for them. */
  setWriting(isWriting: boolean): void
  focusTools(): void
  /** The window for a link. `isTyped`: the two brackets before the cursor asked for it, and it takes their place. */
  openLink(isTyped?: boolean): void
  openDialog(dialog: EditorDialog): void
  /** Between the text and its code. */
  toggleCode(): void
  togglePanel(panel: Panel): void
  /** The focus goes to the page around the text. The cursor stays where it is. */
  leaveText(): void
  /** The focus goes to the next part of the editor, or to the one before. */
  goToPart(isBack: boolean): void
  /** The code of the block at a position. */
  openCode(position: number): void
}

const ShellContext = createContext<Shell | null>(null)
export const ShellProvider = ShellContext.Provider

export function useShell(): Shell {
  const shell = useContext(ShellContext)
  if (!shell) throw new Error('This part belongs into a BlockEditor.')
  return shell
}

/** The state of the text, and a new render after each change of it. */
export function useEditorNow(editor: Editor): EditorState {
  const now = () => editor.state
  return useSyncExternalStore((change) => {
    editor.on('transaction', change)
    return () => { editor.off('transaction', change) }
  }, now, now)
}
