import { Button, Dialog, DialogContent, DialogTitle, Field, Textarea } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { useState, type ComponentType } from 'react'
import { backToText } from '../editing/focus'
import { textAt, ToolButton, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps } from '../types'
import { joinCode, splitCode } from './code-parts'
import { StillFrame } from './Frame'
import { HtmlIcon } from './icons'
import type { EmbedBlockTexts } from './texts'

interface CodeDialogProps {
  readonly words: EmbedBlockTexts
  readonly editor: Editor
  readonly content: string
  onApply(content: string): void
  onClose(): void
}

function CodeDialog({ words, editor, content, onApply, onClose }: CodeDialogProps) {
  const { words: common, dir } = useShell()
  const [parts, setParts] = useState(() => splitCode(content))
  const area = (label: string, name: keyof typeof parts, rows: number) => (
    <Field label={label}>
      <Textarea className="blocks-code" dir="ltr" rows={rows} spellCheck={false} value={parts[name]} onValueChange={(typed) => setParts((now) => ({ ...now, [name]: typed }))} />
    </Field>
  )
  const apply = () => {
    const next = joinCode(parts)
    if (next !== content) onApply(next)
    onClose()
  }
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog blocks-dialog-wide" onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{words.editCode}</DialogTitle>
        <div className="blocks-dialog-fields">
          {area(words.html, 'html', 10)}
          {area(words.css, 'css', 5)}
          {area(words.javascript, 'javascript', 5)}
          <div className="blocks-dialog-actions">
            <Button tone="surface" onClick={onClose}>{common.cancel}</Button>
            <Button tone="accent" onClick={apply}>{common.apply}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const contentOf = ({ values }: Pick<BlockPartProps, 'values'>): string => textAt(values, 'content')

export const htmlView = (words: EmbedBlockTexts): ComponentType<BlockViewProps> => function HtmlView({ values, setValues, readOnly, editor }) {
  const [isOpen, setOpen] = useState(false)
  const content = contentOf({ values })
  return (
    <div className="blocks-html">
      {content.trim() ? (
        <>
          <span className="blocks-hidden">{words.html}</span>
          <StillFrame title={words.previewOf(words.html)} html={content} />
          {/<(?:script|iframe|object|embed|link)\b|\ssrc(?:set)?\s*=|\burl\(|@import/i.test(content) ? <span className="blocks-embed-note">{words.previewHint}</span> : null}
        </>
      ) : (
        <div className="blocks-embed-note">
          <strong>{words.html}</strong>
          <span>{words.htmlEmpty}</span>
          {readOnly ? null : <Button size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>{words.editCode}</Button>}
        </div>
      )}
      {isOpen ? <CodeDialog words={words} editor={editor} content={content} onApply={(next) => setValues({ content: next || undefined })} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}

export const htmlToolbar = (words: EmbedBlockTexts): ComponentType<BlockPartProps> => function HtmlToolbar({ values, setValues, editor }) {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      <ToolButton label={words.editCode} icon={HtmlIcon} aria-haspopup="dialog" onClick={() => setOpen(true)} />
      {isOpen ? <CodeDialog words={words} editor={editor} content={contentOf({ values })} onApply={(next) => setValues({ content: next || undefined })} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
