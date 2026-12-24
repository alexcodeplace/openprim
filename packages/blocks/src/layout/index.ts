import type { BlockType } from '../types.js'
import { accordion, accordionHeading, accordionItem, accordionPanel } from './accordion.js'
import { column, columns } from './columns.js'
import { group } from './group.js'
import { more } from './more.js'
import { nextpage } from './nextpage.js'
import { separator } from './separator.js'
import { spacer } from './spacer.js'
import { tabList, tabPanel, tabPanels, tabs } from './tabs.js'
import { textColumns } from './text-columns.js'

export {
  accordion, accordionHeading, accordionItem, accordionPanel, column, columns, group, more, nextpage, separator, spacer, tabList, tabPanel,
  tabPanels, tabs, textColumns,
}

export const layoutTypes: readonly BlockType[] = [
  group, columns, column, separator, spacer, more, nextpage, accordion, accordionItem, accordionHeading, accordionPanel, tabs, tabList,
  tabPanels, tabPanel, textColumns,
]
