import { Field, Textarea } from '@openprim/ui-primitives'
import { useRef, type ComponentType } from 'react'
import { textAt, useTyping } from '../parts'
import type { BlockViewProps } from '../types'
import { useFirstField } from './first-field'
import type { EmbedBlockTexts } from './texts'

export const shortcodeView = (words: EmbedBlockTexts): ComponentType<BlockViewProps> => function ShortcodeView(view) {
  const { values, setValues, readOnly } = view
  const text = textAt(values, 'text')
  const typing = useTyping(text)
  const field = useRef<HTMLTextAreaElement>(null)
  const leave = useFirstField(field, view, !text && !readOnly)
  return (
    <Field label={words.shortcode} hint={words.shortcodeFieldHint}>
      <Textarea
        ref={field}
        data-saves-letters=""
        className="blocks-code"
        dir="ltr"
        rows={typing.shown.split('\n').length}
        spellCheck={false}
        readOnly={readOnly}
        value={typing.shown}
        onValueChange={(typed) => {
          typing.type(typed)
          typing.save(() => setValues({ text: typed || undefined }))
        }}
        onBlur={typing.end}
        onKeyDown={leave}
      />
    </Field>
  )
}
