import { Button, Dialog, DialogContent, DialogTitle, Field, Textarea } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { useState } from 'react'
import { replaceBlock } from '../editing/commands'
import { backToText } from '../editing/focus'
import { change } from '../editing/history'
import { freely } from '../editing/locks'
import { useShell } from './shell'
import { titleOf } from './titles'

/** The code of one block, with its markers. */
export function CodeDialog({ editor, position, onClose }: { editor: Editor; position: number; onClose(): void }) {
  const { texts, words, dir } = useShell()
  const [node] = useState(() => editor.state.doc.nodeAt(position))
  const [before] = useState(() => (node ? texts.codeOf([node]) : ''))
  const [code, setCode] = useState(before)
  if (!node) return null

  const apply = () => {
    if (code !== before) {
      change(editor, (tr) => replaceBlock(freely(tr), texts, position, (holder) => texts.nodesOf(code, editor.schema, holder)))
    }
    onClose()
  }
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog blocks-dialog-wide" onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{words.codeOfBlock(titleOf(node, texts, words))}</DialogTitle>
        <div className="blocks-dialog-fields">
          <Field label={words.code}><Textarea className="blocks-code" dir="ltr" rows={12} spellCheck={false} value={code} onValueChange={setCode} /></Field>
          <div className="blocks-dialog-actions">
            <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
            <Button tone="accent" onClick={apply}>{words.apply}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
