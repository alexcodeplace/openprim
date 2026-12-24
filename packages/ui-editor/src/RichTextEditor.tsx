import { useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { EDITOR_SURFACE_CLASSES } from './classes'
import { DefaultToolbar, type RichTextEditorToolbarState } from './DefaultToolbar'
import {
  createDefaultExtensions,
  type EditorExtensionConfig,
} from './extensions'
import { useStableExtensionConfig } from './stable-extensions'
import { textsFor, type EditorTexts } from './texts'

export interface RichTextEditorProps {
  value: string
  onValueChange: (html: string) => void
  dir?: 'ltr' | 'rtl'
  'aria-label': string                   // a11y HARD FLOOR — REQUIRED: editor sets role=textbox, so an accessible name is mandatory (WCAG 4.1.2)
  'aria-describedby'?: string
  extensions?: EditorExtensionConfig
  readOnly?: boolean
  className?: string
  renderToolbar?: (state: RichTextEditorToolbarState) => ReactNode
  /** Your own words for the buttons, for example in another language. */
  texts?: Partial<EditorTexts>
}

function useToolbarState(editor: Editor | null): RichTextEditorToolbarState {
  const [, rerender] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    if (!editor) return
    const update = () => rerender()
    editor.on('selectionUpdate', update)
    editor.on('transaction', update)
    return () => {
      editor.off('selectionUpdate', update)
      editor.off('transaction', update)
    }
  }, [editor])

  return {
    editor,
    isBold: editor?.isActive('bold') ?? false,
    isItalic: editor?.isActive('italic') ?? false,
    isH2: editor?.isActive('heading', { level: 2 }) ?? false,
    isBullet: editor?.isActive('bulletList') ?? false,
  }
}

export function RichTextEditor({
  value,
  onValueChange,
  dir = 'ltr',
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  extensions,
  readOnly = false,
  className,
  renderToolbar,
  texts,
}: RichTextEditorProps) {
  const stableExtensions = useStableExtensionConfig(extensions)
  const resolvedExtensions = useMemo(
    () => stableExtensions?.extensions ?? createDefaultExtensions(),
    [stableExtensions],
  )
  const onValueChangeRef = useRef(onValueChange)
  const synchronizingRef = useRef(false)
  const lastEmittedRef = useRef<string | null>(null)
  const previousValueRef = useRef(value)
  const [documentRevision, resetDocumentState] = useReducer((revision: number) => revision + 1, 0)
  onValueChangeRef.current = onValueChange

  const editor = useEditor(
    {
      extensions: resolvedExtensions,
      content: value,
      editable: !readOnly,
      immediatelyRender: false,
      onUpdate: ({ editor: ed }) => {
        if (synchronizingRef.current) return
        const nextHtml = ed.getHTML()
        lastEmittedRef.current = nextHtml
        onValueChangeRef.current(nextHtml)
      },
      editorProps: {
        attributes: {
          dir,
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': ariaLabel,
          ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}),
          'aria-readonly': String(readOnly),
        },
      },
    },
    [resolvedExtensions, documentRevision],
  )

  useEffect(() => {
    if (!editor) return

    const lastEmitted = lastEmittedRef.current
    const propChanged = value !== previousValueRef.current
    const acceptedUserEcho = lastEmitted !== null
      && value === lastEmitted
      && value === editor.getHTML()
    previousValueRef.current = value

    if (acceptedUserEcho) {
      lastEmittedRef.current = null
      return
    }
    if (lastEmitted === null && !propChanged) return

    lastEmittedRef.current = null
    synchronizingRef.current = true
    try {
      editor.chain().setMeta('addToHistory', false).setContent(value, { emitUpdate: false }).run()
    } finally {
      synchronizingRef.current = false
    }

    resetDocumentState()
  })

  useEffect(() => {
    if (!editor) return
    editor.setEditable(!readOnly, false)
  }, [editor, readOnly])

  useEffect(() => {
    if (!editor) return
    const root = editor.view.dom as HTMLElement
    root.setAttribute('dir', dir)
    root.setAttribute('aria-label', ariaLabel)
    root.setAttribute('aria-readonly', String(readOnly))
    if (ariaDescribedBy) root.setAttribute('aria-describedby', ariaDescribedBy)
    else root.removeAttribute('aria-describedby')
  }, [editor, dir, ariaLabel, ariaDescribedBy, readOnly])

  const toolbarState = useToolbarState(editor)

  return (
    <div className={className ? `${EDITOR_SURFACE_CLASSES} ${className}` : EDITOR_SURFACE_CLASSES}>
      {renderToolbar ? renderToolbar(toolbarState) : <DefaultToolbar {...toolbarState} aria-label={textsFor(texts).formatting(ariaLabel)} texts={texts} />}
      <EditorContent editor={editor} />
    </div>
  )
}
