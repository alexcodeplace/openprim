import {
  accordion, accordionHeading, accordionItem, accordionPanel, column, columns, group, more, nextpage, separator, spacer, tabList, tabPanel,
  tabPanels, tabs, textColumns,
} from '@openprim/blocks/layout'
import type { EditorBlock } from '../types'
import {
  AccordionIcon, AddItemIcon, ColumnIcon, ColumnsIcon, GridIcon, GroupIcon, MoreTextIcon, NarrowWideIcon, OneColumnIcon, PageBreakIcon,
  RowIcon, SeparatorIcon, SpacerIcon, StackIcon, TabsIcon, TextColumnsIcon, ThreeColumnsIcon, WideMiddleIcon, WideNarrowIcon,
} from './icons'
import { layoutKeys } from './keys'
import { looks } from './looks'
import { fromTextColumns, kindOf, LAYOUTS, newColumns, newItem, newPanel, newTabs, turnsInto, type GroupKind } from './make'
import { newcomers } from './newcomers'
import { holds, MORE } from './nodes'
import { ON_TABS, tabsTogether } from './tabs'
import { englishTexts, type LayoutBlockTexts } from './texts'
import {
  accordionSettings, accordionToolbar, columnSettings, columnsSettings, columnsToolbar, columnToolbar, groupSettings, groupToolbar,
  itemSettings, itemToolbar, moreSettings, placeSettings, separatorSettings, spacerSettings, tabListSettings, tabsToolbar,
} from './tools'
import { separatorRule } from './typing'
import { moreView, pageBreakView, SeparatorView, spacerView, tabListView, TextColumnsView } from './views'

export type { LayoutBlockTexts } from './texts'

const KINDS = ['row', 'stack', 'grid'] as const
const KIND_ICONS = { row: RowIcon, stack: StackIcon, grid: GridIcon } as const

/**
 * The blocks for groups, columns, lines, space, breaks, accordions and tabs. `texts` has your own words for them. They
 * ask the app for nothing.
 */
export function layoutBlocks(texts: Partial<LayoutBlockTexts> = {}): EditorBlock[] {
  const words: LayoutBlockTexts = { ...englishTexts, ...texts }
  const isKind = (kind: GroupKind) => (values: Parameters<typeof kindOf>[0]) => kindOf(values) === kind
  return [
    {
      type: group,
      choices: [
        { key: 'group', title: words.group, hint: words.groupHint, words: words.groupWords, icon: GroupIcon, values: { layout: LAYOUTS.group } },
        ...KINDS.map((kind) => ({
          key: kind, title: words[kind], hint: words[`${kind}Hint`], words: words[`${kind}Words`], icon: KIND_ICONS[kind], values: { layout: LAYOUTS[kind] }, matches: isKind(kind),
        })),
      ],
      styles: [{ name: 'crop-contents', title: words.lookCropped }],
      Toolbar: groupToolbar(words),
      Settings: groupSettings(words),
      ChildSettings: placeSettings(words),
      turnsInto: turnsInto('columns', 'details', 'cover', 'group', 'quote'),
      extensions: [layoutKeys, looks, newcomers],
    },
    {
      type: columns,
      choices: [
        { key: 'columns', title: words.columns, hint: words.columnsHint, words: words.columnsWords, icon: ColumnsIcon, children: newColumns(null, null) },
        { key: 'columns-one', title: words.oneColumn, hint: words.oneColumnHint, words: words.columnsWords, icon: OneColumnIcon, children: newColumns('100%') },
        { key: 'columns-33-66', title: words.narrowWide, hint: words.rowHint, words: words.columnsWords, icon: NarrowWideIcon, children: newColumns('33.33%', '66.66%') },
        { key: 'columns-66-33', title: words.wideNarrow, hint: words.rowHint, words: words.columnsWords, icon: WideNarrowIcon, children: newColumns('66.66%', '33.33%') },
        { key: 'columns-three', title: words.threeColumns, hint: words.rowHint, words: words.columnsWords, icon: ThreeColumnsIcon, children: newColumns(null, null, null) },
        { key: 'columns-25-50-25', title: words.wideMiddle, hint: words.rowHint, words: words.columnsWords, icon: WideMiddleIcon, children: newColumns('25%', '50%', '25%') },
      ],
      Toolbar: columnsToolbar(words),
      Settings: columnsSettings(words),
      turnsInto: turnsInto('columns', 'details', 'group', 'quote'),
    },
    {
      type: column,
      choices: [{ key: 'column', title: words.column, hint: words.columnHint, icon: ColumnIcon }],
      Toolbar: columnToolbar(words),
      Settings: columnSettings(words),
    },
    {
      type: separator,
      choices: [{ key: 'separator', title: words.separator, hint: words.separatorHint, words: words.separatorWords, icon: SeparatorIcon }],
      styles: [{ name: 'wide', title: words.lookWide }, { name: 'dots', title: words.lookDots }],
      View: SeparatorView,
      Settings: separatorSettings(words),
      turnsInto: turnsInto('columns', 'details', 'group', 'quote', 'spacer'),
      extensions: [separatorRule],
      fromElement: (element) => (element.localName === 'hr' ? { values: {}, fields: {}, children: [] } : null),
    },
    {
      type: spacer,
      choices: [{ key: 'spacer', title: words.spacer, hint: words.spacerHint, words: words.spacerWords, icon: SpacerIcon }],
      View: spacerView(words),
      Settings: spacerSettings(words),
      turnsInto: turnsInto('columns', 'details', 'group', 'quote', 'separator'),
    },
    {
      type: more,
      // A text has one place where lists of posts stop.
      isOffered: ({ doc }) => !holds(doc, MORE),
      choices: [{ key: 'more', title: words.more, hint: words.moreHint, words: words.moreWords, icon: MoreTextIcon }],
      View: moreView(words),
      Settings: moreSettings(words),
      turnsInto: turnsInto('columns', 'details', 'group', 'quote'),
    },
    {
      type: nextpage,
      // Pages are parts of the whole text, and not of a block in it.
      isOffered: ({ depth }) => depth === 0,
      choices: [{ key: 'nextpage', title: words.pageBreak, hint: words.pageBreakHint, words: words.pageBreakWords, icon: PageBreakIcon }],
      View: pageBreakView(words),
      turnsInto: turnsInto('columns', 'details', 'group', 'quote'),
    },
    {
      type: accordion,
      choices: [{ key: 'accordion', title: words.accordion, hint: words.accordionHint, words: words.accordionWords, icon: AccordionIcon, children: [newItem()] }],
      Toolbar: accordionToolbar(words),
      Settings: accordionSettings(words),
    },
    {
      type: accordionItem,
      choices: [{ key: 'accordion-item', title: words.accordionItem, hint: words.accordionItemHint, icon: AddItemIcon, children: newItem().children }],
      Toolbar: itemToolbar(words),
      Settings: itemSettings(words),
    },
    {
      type: accordionHeading,
      fields: { title: { title: words.accordionHeading } },
      element: ({ level }) => `h${typeof level === 'number' ? level : 3}`,
      choices: [{ key: 'accordion-heading', title: words.accordionHeading, hint: '', icon: AccordionIcon }],
      isOffered: false,
      isFixed: true,
    },
    {
      type: accordionPanel,
      choices: [{ key: 'accordion-panel', title: words.accordionPanel, hint: '', icon: AccordionIcon }],
      isOffered: false,
      isFixed: true,
    },
    {
      type: tabs,
      choices: [{ key: 'tabs', title: words.tabs, hint: words.tabsHint, words: words.tabsWords, icon: TabsIcon, children: newTabs() }],
      Toolbar: tabsToolbar(words),
      extensions: [tabsTogether],
    },
    {
      type: tabList,
      choices: [{ key: 'tab-list', title: words.tabList, hint: '', icon: TabsIcon }],
      isOffered: false,
      isFixed: true,
      View: tabListView(words),
      drawsItself: ON_TABS,
      Toolbar: tabsToolbar(words),
      Settings: tabListSettings(words),
    },
    {
      type: tabPanels,
      choices: [{ key: 'tab-panels', title: words.tabPanels, hint: '', icon: TabsIcon }],
      isOffered: false,
      isFixed: true,
      Toolbar: tabsToolbar(words),
    },
    {
      type: tabPanel,
      choices: [{ key: 'tab-panel', title: words.tab, hint: words.tabHint, icon: TabsIcon, children: newPanel() }],
      Toolbar: tabsToolbar(words),
    },
    {
      type: textColumns,
      choices: [{ key: 'text-columns', title: words.textColumns, hint: words.textColumnsHint, icon: TextColumnsIcon }],
      // There are columns for new texts.
      isOffered: false,
      View: TextColumnsView,
      turnsInto: fromTextColumns,
    },
  ]
}
