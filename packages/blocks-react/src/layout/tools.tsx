import type { Json } from '@openprim/blocks'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, Select, Switch } from '@openprim/ui-primitives'
import type { ComponentType } from 'react'
import { focusText } from '../editing/focus'
import { useEditorNow } from '../editor/shell'
import { change } from '../editing/history'
import { changeAt, SettingsGroup, styleOf, textAt, TextSetting, ToolButton, ToolMenu, useShell, valueAt, withStyle } from '../parts'
import type { BlockPartProps, ChildSettingsProps } from '../types'
import { addItem, changeTitles, type TitleLook } from './accordion'
import { addColumn, placeColumns } from './columns'
import {
  AddBesideIcon, AddItemIcon, AddTabIcon, BottomIcon, GridIcon, GroupIcon, LevelIcon, MiddleIcon, RemoveTabIcon, RowIcon, StackIcon, StretchIcon,
  TopIcon,
} from './icons'
import { kindOf, LAYOUTS, type GroupKind } from './make'
import { ACCORDION, around } from './nodes'
import { isInRow, widthOf, withWidth } from './spacer'
import { addTab, removeTab, tabsAround } from './tabs'
import type { LayoutBlockTexts } from './texts'

type Part = (words: LayoutBlockTexts) => ComponentType<BlockPartProps>

interface MenuProps {
  readonly label: string
  readonly icon: ComponentType
  readonly value: string
  readonly options: Readonly<Record<string, string>>
  onChoose(value: string): void
  afterwards(): void
}

const ChoiceMenu = ({ label, icon, value, options, onChoose, afterwards }: MenuProps) => (
  <ToolMenu label={label} icon={icon} afterwards={afterwards}>
    <DropdownMenuRadioGroup value={value} onValueChange={onChoose}>
      {Object.entries(options).map(([key, title]) => <DropdownMenuRadioItem key={key} value={key}>{title}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </ToolMenu>
)

const asOptions = (options: Readonly<Record<string, string>>) => Object.entries(options).map(([value, label]) => ({ value, label }))

const KIND_ICONS: Readonly<Record<GroupKind, ComponentType>> = { group: GroupIcon, row: RowIcon, stack: StackIcon, grid: GridIcon }

/** Another kind of group starts with a fresh layout, because the settings of the old kind mean nothing there. */
export const groupToolbar: Part = (words) => function GroupToolbar({ values, setValues, editor }) {
  const kind = kindOf(values)
  return (
    <ChoiceMenu
      label={words.kindOfGroup}
      icon={KIND_ICONS[kind]}
      value={kind}
      options={{ group: words.group, row: words.row, stack: words.stack, grid: words.grid }}
      onChoose={(next) => { if (next !== kind) setValues({ layout: LAYOUTS[next as GroupKind] }) }}
      afterwards={() => focusText(editor)}
    />
  )
}

const ELEMENTS = ['div', 'header', 'main', 'section', 'article', 'aside', 'footer']

export const groupSettings: Part = (words) => function GroupSettings({ values, setValues }) {
  const { words: common } = useShell()
  const kind = kindOf(values)
  const element = textAt(values, 'tagName') || 'div'
  const place = textAt(values, 'layout', 'verticalAlignment')
  return (
    <SettingsGroup title={words[kind]} isOpen>
      {kind === 'row' || kind === 'stack' ? (
        <Select
          label={words.verticalPlace}
          value={place}
          options={asOptions({
            '': common.standard, top: words.top, center: words.middle, bottom: words.bottom,
            ...(kind === 'row' ? { stretch: words.stretch } : { 'space-between': common.justifyBetween }),
          })}
          onValueChange={(next) => setValues(changeAt(values, ['layout', 'verticalAlignment'], next || undefined))}
        />
      ) : null}
      {kind === 'grid' ? (
        <Switch
          label={words.fillWidth}
          hint={words.fillWidthHint}
          checked={valueAt(values, ['layout', 'autoFit']) === true}
          onCheckedChange={(isOn) => setValues(changeAt(values, ['layout', 'autoFit'], isOn || undefined))}
        />
      ) : null}
      <Select
        label={words.element}
        hint={words.elementHint}
        value={element}
        options={[...new Set([...ELEMENTS, element])].map((name) => ({ value: name, label: `<${name}>` }))}
        onValueChange={(next) => setValues({ tagName: next === 'div' ? undefined : next })}
      />
    </SettingsGroup>
  )
}

const countOf = (typed: string): number | undefined => (/^\d{1,3}$/.test(typed) && Number(typed) > 0 ? Number(typed) : undefined)

/** What a block in a row or a grid can say about its place there. */
export const placeSettings = (words: LayoutBlockTexts): ComponentType<ChildSettingsProps> => function PlaceSettings({ values, setValues, around: box }) {
  const { words: common } = useShell()
  const kind = kindOf(box)
  const set = (changes: Readonly<Record<string, Json | undefined>>) => {
    let { style } = values
    for (const [name, value] of Object.entries(changes)) {
      style = changeAt(style === undefined ? {} : { style }, ['style', 'layout', name], value).style
    }
    setValues({ style })
  }
  if (kind === 'grid') {
    return (
      <SettingsGroup title={words.placeInGrid} isOpen>
        <TextSetting label={words.columnSpan} inputMode="numeric" value={textAt(values, 'style', 'layout', 'columnSpan')} onChange={(typed) => set({ columnSpan: countOf(typed) })} />
        <TextSetting label={words.rowSpan} inputMode="numeric" value={textAt(values, 'style', 'layout', 'rowSpan')} onChange={(typed) => set({ rowSpan: countOf(typed) })} />
      </SettingsGroup>
    )
  }
  if (kind !== 'row') return null
  const stretch = textAt(values, 'style', 'layout', 'selfStretch')
  const hasSize = stretch === 'fixed' || stretch === 'fixedNoShrink'
  return (
    <SettingsGroup title={words.placeInRow} isOpen>
      <Select
        label={words.widthInRow}
        value={stretch === 'fit' ? '' : stretch}
        options={asOptions({ '': words.widthFit, fill: words.widthGrow, fixed: words.widthMost, fixedNoShrink: words.widthFixed })}
        onValueChange={(next) => set({ selfStretch: next || undefined, ...(next.startsWith('fixed') ? {} : { flexSize: undefined }) })}
      />
      {hasSize ? (
        <TextSetting label={words.size} hint={common.sizeHint} value={textAt(values, 'style', 'layout', 'flexSize')} onChange={(typed) => set({ flexSize: typed || undefined })} />
      ) : null}
    </SettingsGroup>
  )
}

const PLACE_ICONS: Readonly<Record<string, ComponentType>> = { center: MiddleIcon, bottom: BottomIcon, stretch: StretchIcon }

const placeMenu = (words: LayoutBlockTexts, canStretch: boolean): ComponentType<BlockPartProps> => function PlaceMenu({ values, editor }) {
  const { words: common } = useShell()
  const place = textAt(values, 'verticalAlignment')
  return (
    <>
      <ChoiceMenu
        label={words.verticalPlace}
        icon={PLACE_ICONS[place] ?? TopIcon}
        value={place}
        options={{ '': common.standard, top: words.top, center: words.middle, bottom: words.bottom, ...(canStretch && { stretch: words.stretch }) }}
        onChoose={(next) => { change(editor, (tr) => placeColumns(tr, next || undefined)) }}
        afterwards={() => focusText(editor)}
      />
      <ToolButton label={words.addColumn} icon={AddBesideIcon} onClick={() => { change(editor, addColumn) }} />
    </>
  )
}

export const columnsToolbar: Part = (words) => placeMenu(words, false)
export const columnToolbar: Part = (words) => placeMenu(words, true)

export const columnsSettings: Part = (words) => function ColumnsSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.columns} isOpen>
      <Switch
        label={words.stacks}
        hint={words.stacksHint}
        checked={values.isStackedOnMobile !== false}
        onCheckedChange={(isOn) => setValues({ isStackedOnMobile: isOn ? undefined : false })}
      />
    </SettingsGroup>
  )
}

export const columnSettings: Part = (words) => function ColumnSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.column} isOpen>
      <TextSetting
        label={words.columnWidth}
        hint={words.columnWidthHint}
        value={textAt(values, 'width')}
        onChange={(typed) => setValues({ width: /^\d+(?:\.\d+)?$/.test(typed) ? `${typed}%` : typed || undefined })}
      />
    </SettingsGroup>
  )
}

export const separatorSettings: Part = (words) => function SeparatorSettings({ values, setValues }) {
  const { words: common } = useShell()
  const look = styleOf(values)
  const looks = { '': common.standard, wide: words.lookWide, dots: words.lookDots }
  return (
    <SettingsGroup title={words.separator} isOpen>
      <Select
        label={words.look}
        value={look}
        options={asOptions(look in looks ? looks : { ...looks, [look]: look })}
        onValueChange={(next) => setValues(withStyle(values, next))}
      />
      <Select
        label={words.lineElement}
        value={textAt(values, 'tagName') || 'hr'}
        options={asOptions({ hr: words.lineElementRule, div: words.lineElementPlain })}
        onValueChange={(next) => setValues({ tagName: next === 'hr' ? undefined : next })}
      />
    </SettingsGroup>
  )
}

export const spacerSettings: Part = (words) => function SpacerSettings({ values, setValues, editor }) {
  const { words: common } = useShell()
  const isWide = isInRow(useEditorNow(editor).selection.$from)
  const inPixels = (typed: string) => (/^\d+(?:\.\d+)?$/.test(typed) ? `${typed}px` : typed || undefined)
  return (
    <SettingsGroup title={words.spacer} isOpen>
      <TextSetting label={common.height} hint={common.sizeHint} value={textAt(values, 'height')} onChange={(typed) => setValues({ height: inPixels(typed) })} />
      {isWide ? (
        <TextSetting label={words.widthInRow} hint={common.sizeHint} value={widthOf(values)} onChange={(typed) => setValues(withWidth(values, inPixels(typed) ?? ''))} />
      ) : null}
    </SettingsGroup>
  )
}

export const moreSettings: Part = (words) => function MoreSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.more} isOpen>
      <Switch label={words.noTeaser} hint={words.noTeaserHint} checked={values.noTeaser === true} onCheckedChange={(isOn) => setValues({ noTeaser: isOn || undefined })} />
    </SettingsGroup>
  )
}

const LEVELS = [1, 2, 3, 4, 5, 6] as const

const changeLook = (editor: BlockPartProps['editor'], look: TitleLook) => {
  change(editor, (tr) => {
    const accordion = around(tr.selection.$from, ACCORDION)
    return accordion !== null && changeTitles(tr, accordion.start, look)
  })
}

export const accordionToolbar: Part = (words) => function AccordionToolbar({ values, editor }) {
  return (
    <>
      <ChoiceMenu
        label={words.titleLevel}
        icon={LevelIcon}
        value={textAt(values, 'headingLevel')}
        options={Object.fromEntries(LEVELS.map((level) => [String(level), words.headingOf(level)]))}
        onChoose={(next) => changeLook(editor, { level: Number(next) })}
        afterwards={() => focusText(editor)}
      />
      <ToolButton label={words.addItem} icon={AddItemIcon} onClick={() => { change(editor, addItem) }} />
    </>
  )
}

export const accordionSettings: Part = (words) => function AccordionSettings({ values, setValues, editor }) {
  return (
    <SettingsGroup title={words.accordion} isOpen>
      <Switch label={words.autoclose} hint={words.autocloseHint} checked={values.autoclose === true} onCheckedChange={(isOn) => setValues({ autoclose: isOn || undefined })} />
      <Switch label={words.showIcon} checked={values.showIcon !== false} onCheckedChange={(isOn) => changeLook(editor, { showIcon: isOn ? undefined : false })} />
      {values.showIcon === false ? null : (
        <Select
          label={words.iconSide}
          value={values.iconPosition === 'left' ? 'left' : 'right'}
          options={asOptions({ left: words.iconLeft, right: words.iconRight })}
          onValueChange={(next) => changeLook(editor, { iconPosition: next === 'left' ? next : undefined })}
        />
      )}
    </SettingsGroup>
  )
}

export const itemToolbar: Part = (words) => function ItemToolbar({ editor }) {
  return <ToolButton label={words.addItem} icon={AddItemIcon} onClick={() => { change(editor, addItem) }} />
}

export const itemSettings: Part = (words) => function ItemSettings({ values, setValues }) {
  return (
    <SettingsGroup title={words.accordionItem} isOpen>
      <Switch label={words.isOpen} checked={values.openByDefault === true} onCheckedChange={(isOn) => setValues({ openByDefault: isOn || undefined })} />
    </SettingsGroup>
  )
}

/** The same for all parts, because the names and the contents of the tabs change together. */
export const tabsToolbar: Part = (words) => function TabsToolbar({ editor }) {
  const { selection } = useEditorNow(editor)
  const tabs = tabsAround(selection.$from)
  return (
    <>
      <ToolButton label={words.addTab} icon={AddTabIcon} disabled={!tabs?.holder} onClick={() => { change(editor, addTab) }} />
      <ToolButton label={words.removeTab} icon={RemoveTabIcon} disabled={(tabs?.panels.length ?? 0) < 2} onClick={() => { change(editor, (tr) => removeTab(tr, editor.state)) }} />
    </>
  )
}

const JUSTIFY = ['left', 'center', 'right', 'space-between']

/** The names stand in a row that wraps, and only their placement can change. */
export const tabListSettings: Part = (words) => function TabListSettings({ values, setValues }) {
  const { words: common } = useShell()
  const now = textAt(values, 'layout', 'justifyContent')
  const titles = [common.justifyStart, common.justifyCenter, common.justifyEnd, common.justifyBetween]
  return (
    <SettingsGroup title={words.tabList} isOpen>
      <Select
        label={common.justify}
        value={now}
        options={[{ value: '', label: common.standard }, ...JUSTIFY.map((value, index) => ({ value, label: titles[index]! }))]}
        onValueChange={(next) => setValues({ layout: next ? { type: 'flex', flexWrap: 'wrap', justifyContent: next } : undefined })}
      />
    </SettingsGroup>
  )
}
