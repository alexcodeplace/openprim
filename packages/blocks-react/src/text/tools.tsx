import { DropdownMenuRadioGroup, DropdownMenuRadioItem, Select, Switch } from '@openprim/ui-primitives'
import type { ComponentType } from 'react'
import { focusText } from '../editing/focus'
import { SettingsGroup, textAt, TextSetting, ToolButton, ToolMenu, useShell } from '../parts'
import type { BlockPartProps } from '../types'
import { change } from '../editing/history'
import { BulletedListIcon, HeadingIcon, IndentIcon, NumberedListIcon, OutdentIcon } from './icons'
import { indentItems, outdentItems } from './list-keys'
import type { TextBlockTexts } from './texts'

type Part = (words: TextBlockTexts) => ComponentType<BlockPartProps>

const LEVELS = [1, 2, 3, 4, 5, 6] as const

export const headingToolbar: Part = (words) => function HeadingToolbar({ values, setValues, editor }) {
  return (
    <ToolMenu label={words.headingLevel} icon={HeadingIcon} afterwards={() => focusText(editor)}>
      <DropdownMenuRadioGroup value={textAt(values, 'level')} onValueChange={(next) => setValues({ level: Number(next) })}>
        {LEVELS.map((level) => <DropdownMenuRadioItem key={level} value={String(level)}>{words.headingOf(level)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </ToolMenu>
  )
}

export const listToolbar: Part = (words) => function ListToolbar({ values, setValues }) {
  const isNumbered = values.ordered === true
  return (
    <>
      <ToolButton label={words.bulletedList} icon={BulletedListIcon} pressed={!isNumbered} onClick={() => setValues({ ordered: undefined })} />
      <ToolButton label={words.numberedList} icon={NumberedListIcon} pressed={isNumbered} onClick={() => setValues({ ordered: true })} />
    </>
  )
}

export const listItemToolbar: Part = (words) => function ListItemToolbar({ editor }) {
  // On a transaction that nobody sends, to know whether it would do something.
  const can = (move: typeof indentItems) => move(editor.state.tr)
  return (
    <>
      <ToolButton label={words.outdent} icon={OutdentIcon} aria-keyshortcuts="Shift+Tab" disabled={!can(outdentItems)} onClick={() => change(editor, outdentItems)} />
      <ToolButton label={words.indent} icon={IndentIcon} aria-keyshortcuts="Tab" disabled={!can(indentItems)} onClick={() => change(editor, indentItems)} />
    </>
  )
}

export const paragraphSettings: Part = (words) => function ParagraphSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.paragraph} isOpen>
      <Switch label={words.dropCap} hint={words.dropCapHint} checked={values.dropCap === true} onCheckedChange={(isOn) => setValues({ dropCap: isOn || undefined })} />
    </SettingsGroup>
  )
}

export const listSettings: Part = (words) => function ListSettings({ values, setValues }) {
  const { words: common } = useShell()
  if (values.ordered !== true) return null
  const numbers = [
    { value: '', label: common.standard },
    { value: 'decimal', label: words.numbersDecimal },
    { value: 'upper-alpha', label: words.numbersUpperAlpha },
    { value: 'lower-alpha', label: words.numbersLowerAlpha },
    { value: 'upper-roman', label: words.numbersUpperRoman },
    { value: 'lower-roman', label: words.numbersLowerRoman },
  ]
  return (
    <SettingsGroup title={words.numberedList} isOpen>
      <Select label={words.numbers} options={numbers} value={textAt(values, 'type')} onValueChange={(next) => setValues({ type: next || undefined })} />
      <TextSetting
        label={words.firstNumber}
        inputMode="numeric"
        value={textAt(values, 'start')}
        onChange={(typed) => setValues({ start: /^-?\d{1,9}$/.test(typed) ? Number(typed) : undefined })}
      />
      <Switch label={words.reversed} checked={values.reversed === true} onCheckedChange={(isOn) => setValues({ reversed: isOn || undefined })} />
    </SettingsGroup>
  )
}

export const detailsSettings: Part = (words) => function DetailsSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.details} isOpen>
      <Switch label={words.isOpen} checked={values.showContent === true} onCheckedChange={(isOn) => setValues({ showContent: isOn || undefined })} />
      <TextSetting label={words.detailsName} hint={words.detailsNameHint} value={textAt(values, 'name')} onChange={(name) => setValues({ name: name || undefined })} />
    </SettingsGroup>
  )
}
