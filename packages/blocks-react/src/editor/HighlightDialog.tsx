import { Button, Dialog, DialogContent, DialogTitle } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { useState } from 'react'
import { tagOf } from '../document/formats'
import { backToText } from '../editing/focus'
import { change } from '../editing/history'
import { ColorSetting, type PresetValue } from '../parts/settings'
import { useShell } from './shell'

/** Without it a browser paints every highlight yellow. */
const CLEAR = 'rgba(0, 0, 0, 0)'

export interface HighlightColors {
  readonly text: PresetValue
  readonly background: PresetValue
}

const styleOf = (style: string, name: string): string => {
  const found = style.split(';').map((part) => part.split(/:(.*)/s)).find(([property]) => property!.trim().toLowerCase() === name)
  return found?.[1]?.trim() ?? ''
}

export function readHighlight({ class: classes = '', style = '' }: Readonly<Record<string, string>>): HighlightColors {
  const names = classes.split(/\s+/)
  const background = names.map((name) => /^has-(.+)-background-color$/.exec(name)?.[1]).find(Boolean) ?? ''
  const text = names.filter((name) => name !== 'has-inline-color' && !name.endsWith('-background-color')).map((name) => /^has-(.+)-color$/.exec(name)?.[1]).find(Boolean) ?? ''
  const own = styleOf(style, 'background-color')
  return {
    text: { slug: text, own: text ? '' : styleOf(style, 'color') },
    background: { slug: background, own: background || own.replaceAll(' ', '') === CLEAR.replaceAll(' ', '') ? '' : own },
  }
}

export function writeHighlight({ text, background }: HighlightColors): Record<string, string> {
  const style = [
    background.own ? `background-color:${background.own}` : background.slug ? '' : `background-color:${CLEAR}`,
    text.own ? `color:${text.own}` : '',
  ].filter(Boolean).join(';')
  const classes = [background.slug && `has-${background.slug}-background-color`, 'has-inline-color', text.slug && `has-${text.slug}-color`].filter(Boolean).join(' ')
  return { ...(style ? { style } : {}), class: classes }
}

export function HighlightDialog({ editor, onClose }: { editor: Editor; onClose(): void }) {
  const { words, presets, dir } = useShell()
  const { $from } = editor.state.selection
  const type = editor.schema.marks.highlight!
  const mark = type.isInSet($from.marks()) ?? type.isInSet($from.nodeAfter?.marks ?? [])
  const [colors, setColors] = useState<HighlightColors>(() => readHighlight(mark ? tagOf(mark).attributes : {}))
  const isEmpty = [colors.text, colors.background].every(({ slug, own }) => !slug && !own)
  const remove = () => {
    const { from, to, empty } = editor.state.selection
    if (empty) editor.chain().extendMarkRange('highlight').unsetMark('highlight').run()
    else change(editor, (tr) => tr.removeMark(from, to, type))
    onClose()
  }
  const apply = () => {
    if (isEmpty) return remove()
    // At the cursor, it is the words that already have it.
    if (editor.state.selection.empty) editor.commands.extendMarkRange('highlight')
    const { selection } = editor.state
    change(editor, (tr) => tr.removeMark(selection.from, selection.to, type)
      .addMark(selection.from, selection.to, type.create({ tag: 'mark', attributes: writeHighlight(colors) })))
    onClose()
  }
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog" onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{words.highlight}</DialogTitle>
        <div className="blocks-dialog-fields">
          <ColorSetting label={words.textColor} presets={presets.colors} value={colors.text} onChange={(text) => setColors((now) => ({ ...now, text }))} />
          <ColorSetting label={words.backgroundColor} presets={presets.colors} value={colors.background} onChange={(background) => setColors((now) => ({ ...now, background }))} />
          <div className="blocks-dialog-actions">
            {mark ? <Button tone="danger" onClick={remove}>{words.removeHighlight}</Button> : null}
            <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
            <Button tone="accent" onClick={apply}>{words.apply}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
