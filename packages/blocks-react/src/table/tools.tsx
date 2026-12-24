import type { Attributes } from '@openprim/blocks'
import { isButtonAddress } from '@openprim/blocks/table'
import { Button, Dialog, DialogContent, DialogTitle, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, Select, Switch } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { isInTable, selectionCell } from '@tiptap/pm/tables'
import { useState, type ComponentType } from 'react'
import { chosenBlocks } from '../editing/block-selection'
import { backToText, focusText } from '../editing/focus'
import { change } from '../editing/history'
import * as actions from '../editor/actions'
import { LinkIcon, TextCenterIcon, TextLeftIcon, TextRightIcon } from '../editor/icons'
import { changeAt, LinkField, PresetSetting, readAddress, SettingsGroup, styleOf, textAt, TextSetting, ToolButton, ToolMenu, useShell, withStyle } from '../parts'
import { presetSlug, presetValue } from '../supports/values'
import type { BlockPartProps } from '../types'
import { addColumn, addRow, alignColumns, hasPart, inTable, isPossible, moveLines, removeColumns, removeRows, switchPart } from './edit'
import { HeightIcon, PlacementIcon, RowsIcon } from './icons'
import type { TableBlockTexts } from './texts'

type Part = (words: TableBlockTexts) => ComponentType<BlockPartProps>

interface ChoiceMenuProps {
  readonly label: string
  readonly icon: ComponentType
  readonly editor: Editor
  readonly value: string
  readonly options: Readonly<Record<string, string>>
  readonly disabled?: boolean
  onChange(value: string): void
}

/** A button in the toolbar that offers one of several. */
const ChoiceMenu = ({ label, icon, editor, value, options, disabled = false, onChange }: ChoiceMenuProps) => (
  <ToolMenu label={label} icon={icon} disabled={disabled} afterwards={() => focusText(editor)}>
    <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
      {Object.entries(options).map(([key, title]) => <DropdownMenuRadioItem key={key} value={key}>{title}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </ToolMenu>
)

/** It stands in a menu, so it only looks for its place while that is open. */
function MoveItem({ editor, what, step, label }: { editor: Editor; what: 'row' | 'column'; step: -1 | 1; label: string }) {
  const command = moveLines(what, step)
  return <DropdownMenuItem disabled={!isPossible(editor.state, command)} onSelect={() => { inTable(editor, command) }}>{label}</DropdownMenuItem>
}

export const tableToolbar: Part = (words) => function TableToolbar({ editor }) {
  const shell = useShell()
  const { words: common } = shell
  const { state } = editor
  const isHere = isInTable(state)
  const align = isHere ? String(selectionCell(state).nodeAfter?.attrs.align ?? '') : ''
  const item = (label: string, act: () => void) => <DropdownMenuItem onSelect={act}>{label}</DropdownMenuItem>
  // A table without rows is none, so the last ones take it with them.
  const remove = (command: typeof removeRows) => () => { if (!inTable(editor, command)) actions.remove(editor, shell) }
  return (
    <>
      <ToolMenu label={words.rowsAndColumns} icon={RowsIcon} disabled={!isHere} afterwards={() => focusText(editor)}>
        {item(words.addRowAbove, () => inTable(editor, addRow('above')))}
        {item(words.addRowBelow, () => inTable(editor, addRow('below')))}
        <MoveItem editor={editor} what="row" step={-1} label={words.moveRowUp} />
        <MoveItem editor={editor} what="row" step={1} label={words.moveRowDown} />
        {item(words.removeRow, remove(removeRows))}
        <DropdownMenuSeparator />
        {item(words.addColumnBefore, () => inTable(editor, addColumn('before')))}
        {item(words.addColumnAfter, () => inTable(editor, addColumn('after')))}
        <MoveItem editor={editor} what="column" step={-1} label={words.moveColumnBack} />
        <MoveItem editor={editor} what="column" step={1} label={words.moveColumnOn} />
        {item(words.removeColumn, remove(removeColumns))}
      </ToolMenu>
      <ChoiceMenu
        label={words.columnAlignment}
        icon={{ center: TextCenterIcon, right: TextRightIcon }[align] ?? TextLeftIcon}
        editor={editor}
        disabled={!isHere}
        value={align}
        options={{ '': common.standard, left: common.textAlignLeft, center: common.textAlignCenter, right: common.textAlignRight }}
        onChange={(next) => inTable(editor, alignColumns(next || null))}
      />
    </>
  )
}

export const tableSettings: Part = (words) => function TableSettings({ values, setValues, editor }) {
  const { start, nodes: [figure] } = chosenBlocks(editor.state.selection)
  const grid = figure?.firstChild
  const partSwitch = (part: 'head' | 'foot', label: string) => grid && (
    <Switch label={label} checked={hasPart(grid, part)} onCheckedChange={(isOn) => { change(editor, (tr) => switchPart(tr, start + 2, part, isOn)) }} />
  )
  return (
    <SettingsGroup title={words.table} isOpen>
      {partSwitch('head', words.header)}
      {partSwitch('foot', words.footer)}
      <Switch label={words.fixedColumns} hint={words.fixedColumnsHint} checked={values.hasFixedLayout !== false} onCheckedChange={(isOn) => setValues({ hasFixedLayout: isOn ? undefined : false })} />
      <Switch label={words.stripes} checked={styleOf(values) === 'stripes'} onCheckedChange={(isOn) => setValues(withStyle(values, isOn ? 'stripes' : ''))} />
    </SettingsGroup>
  )
}

export const buttonsToolbar: Part = (words) => function ButtonsToolbar({ values, setValues, editor }) {
  const { words: common } = useShell()
  const menu = (name: string, label: string, icon: ComponentType, options: Readonly<Record<string, string>>) => (
    <ChoiceMenu
      label={label}
      icon={icon}
      editor={editor}
      value={textAt(values, 'layout', name)}
      options={options}
      onChange={(next) => setValues(changeAt(values, ['layout', name], next || undefined))}
    />
  )
  // WordPress saves nothing for the first one of each.
  return (
    <>
      {menu('justifyContent', common.justify, PlacementIcon, {
        '': common.justifyStart, center: common.justifyCenter, right: common.justifyEnd, 'space-between': common.justifyBetween,
      })}
      {textAt(values, 'layout', 'orientation') === 'vertical' ? null : menu('verticalAlignment', words.heights, HeightIcon, {
        '': words.heightsMiddle, top: words.heightsTop, bottom: words.heightsBottom, stretch: words.heightsStretch,
      })}
    </>
  )
}

const NEW_TAB = ['noreferrer', 'noopener']

/** The address and what belongs to it. `null` when a button may not lead there. */
function linkValues(values: Attributes, typed: string, isNewTab: boolean) {
  if (!typed.trim()) return { url: undefined, linkTarget: undefined, rel: undefined }
  const before = textAt(values, 'url')
  const url = typed === before ? before : readAddress(typed)
  if (!url || !isButtonAddress(url)) return null
  if (isNewTab === (textAt(values, 'linkTarget') === '_blank')) return { url }
  const rel = [...textAt(values, 'rel').split(/\s+/).filter((one) => one && !NEW_TAB.includes(one)), ...(isNewTab ? NEW_TAB : [])].join(' ')
  return { url, linkTarget: isNewTab ? '_blank' : undefined, rel: rel || undefined }
}

type AddressDialogProps = Pick<BlockPartProps, 'values' | 'setValues' | 'editor'> & { readonly title: string; onClose(): void }

function AddressDialog({ title, values, setValues, editor, onClose }: AddressDialogProps) {
  const { words, dir } = useShell()
  const [address, setAddress] = useState(textAt(values, 'url'))
  const [isNewTab, setNewTab] = useState(textAt(values, 'linkTarget') === '_blank')
  const [isWrong, setWrong] = useState(false)
  const put = (next: string) => {
    setAddress(next)
    setWrong(false)
  }
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog" onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{title}</DialogTitle>
        <form
          className="blocks-dialog-fields"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            // A form around the editor must not be sent with it.
            event.stopPropagation()
            const next = linkValues(values, address, isNewTab)
            if (!next) return setWrong(true)
            setValues(next)
            onClose()
          }}
        >
          <LinkField autoFocus value={address} error={isWrong ? words.linkWrong : undefined} onChange={put} onChoose={({ url }) => put(url)} />
          <Switch label={words.linkNewTab} checked={isNewTab} onCheckedChange={setNewTab} />
          <div className="blocks-dialog-actions">
            <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
            <Button type="submit" tone="accent">{words.apply}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const buttonToolbar: Part = (words) => function ButtonToolbar({ values, setValues, editor }) {
  const [isOpen, setOpen] = useState(false)
  if (values.tagName === 'button') return null
  return (
    <>
      <ToolButton label={words.address} icon={LinkIcon} pressed={textAt(values, 'url') !== ''} aria-haspopup="dialog" onClick={() => setOpen(true)} />
      {isOpen ? <AddressDialog title={words.address} values={values} setValues={setValues} editor={editor} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

const WIDTHS = ['25', '50', '75', '100'].map((slug) => ({ slug, name: `${slug}%`, value: `${slug}%` }))
const WIDTH = ['style', 'dimensions', 'width'] as const

export const buttonSettings: Part = (words) => function ButtonSettings({ values, setValues }) {
  const { words: common } = useShell()
  const isLink = values.tagName !== 'button'
  const width = textAt(values, ...WIDTH)
  const slug = presetSlug(width, 'dimension') ?? ''
  return (
    <SettingsGroup title={words.button} isOpen>
      <Select
        label={words.look}
        value={styleOf(values)}
        options={[{ value: '', label: common.standard }, { value: 'fill', label: words.lookFilled }, { value: 'outline', label: words.lookOutline }]}
        onValueChange={(next) => setValues(withStyle(values, next))}
      />
      <PresetSetting
        label={common.width}
        presets={WIDTHS}
        value={{ slug, own: slug ? '' : width }}
        onChange={(next) => setValues(changeAt(values, WIDTH, next.slug ? presetValue('dimension', next.slug) : next.own || undefined))}
      />
      <Select
        label={words.use}
        hint={words.useHint}
        value={isLink ? 'a' : 'button'}
        options={[{ value: 'a', label: words.useLink }, { value: 'button', label: words.useForm }]}
        onValueChange={(next) => setValues({ tagName: next === 'a' ? undefined : next })}
      />
      <TextSetting label={words.tooltip} hint={words.tooltipHint} value={textAt(values, 'title')} onChange={(title) => setValues({ title: title || undefined })} />
      {isLink ? <TextSetting label={words.relation} hint={words.relationHint} value={textAt(values, 'rel')} onChange={(rel) => setValues({ rel: rel || undefined })} /> : null}
    </SettingsGroup>
  )
}
