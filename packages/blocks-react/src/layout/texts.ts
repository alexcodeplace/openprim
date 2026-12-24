/** The words of the blocks for layout. */
export interface LayoutBlockTexts {
  group: string
  groupHint: string
  groupWords: string
  row: string
  rowHint: string
  rowWords: string
  stack: string
  stackHint: string
  stackWords: string
  grid: string
  gridHint: string
  gridWords: string
  kindOfGroup: string
  element: string
  elementHint: string
  verticalPlace: string
  top: string
  middle: string
  bottom: string
  stretch: string
  fillWidth: string
  fillWidthHint: string

  /** Of a block in a row or a grid. */
  placeInRow: string
  widthInRow: string
  widthFit: string
  widthGrow: string
  widthMost: string
  widthFixed: string
  size: string
  placeInGrid: string
  columnSpan: string
  rowSpan: string

  columns: string
  columnsHint: string
  columnsWords: string
  oneColumn: string
  oneColumnHint: string
  narrowWide: string
  wideNarrow: string
  threeColumns: string
  wideMiddle: string
  stacks: string
  stacksHint: string
  column: string
  columnHint: string
  addColumn: string
  columnWidth: string
  columnWidthHint: string

  separator: string
  separatorHint: string
  separatorWords: string
  look: string
  lookWide: string
  lookDots: string
  lookCropped: string
  lineElement: string
  lineElementRule: string
  lineElementPlain: string

  spacer: string
  spacerHint: string
  spacerWords: string
  spacerHandle: string

  more: string
  moreHint: string
  moreWords: string
  moreText: string
  moreTextHint: string
  noTeaser: string
  noTeaserHint: string

  pageBreak: string
  pageBreakHint: string
  pageBreakWords: string

  accordion: string
  accordionHint: string
  accordionWords: string
  accordionItem: string
  accordionItemHint: string
  accordionHeading: string
  accordionPanel: string
  addItem: string
  titleLevel: string
  headingOf(level: number): string
  autoclose: string
  autocloseHint: string
  showIcon: string
  iconSide: string
  iconLeft: string
  iconRight: string
  isOpen: string

  tabs: string
  tabsHint: string
  tabsWords: string
  tabList: string
  tabPanels: string
  tab: string
  tabHint: string
  tabName: string
  tabNameOf(place: number, total: number): string
  addTab: string
  removeTab: string

  textColumns: string
  textColumnsHint: string
}

export const englishTexts: LayoutBlockTexts = {
  group: 'Group',
  groupHint: 'Keeps blocks together, with one background or width',
  groupWords: 'box section container wrapper',
  row: 'Row',
  rowHint: 'Blocks beside each other',
  rowWords: 'horizontal side by side flex',
  stack: 'Stack',
  stackHint: 'Blocks below each other, with the same space between them',
  stackWords: 'vertical flex',
  grid: 'Grid',
  gridHint: 'Blocks in lines and columns, such as cards',
  gridWords: 'cards tiles',
  kindOfGroup: 'Kind of group',
  element: 'HTML element',
  elementHint: 'Tells screen readers and search engines what this part of the page is.',
  verticalPlace: 'Vertical placement',
  top: 'Top',
  middle: 'Middle',
  bottom: 'Bottom',
  stretch: 'Same height',
  fillWidth: 'Fill the whole width',
  fillWidthHint: 'A few blocks get wider instead of leaving space behind them.',

  placeInRow: 'In the row',
  widthInRow: 'Width in the row',
  widthFit: 'As wide as its content',
  widthGrow: 'Takes the space that is left',
  widthMost: 'Own width, narrower when there is no space',
  widthFixed: 'Own width, always',
  size: 'Own width',
  placeInGrid: 'In the grid',
  columnSpan: 'Columns it takes',
  rowSpan: 'Lines it takes',

  columns: 'Columns',
  columnsHint: 'Two equal columns',
  columnsWords: 'side by side layout',
  oneColumn: 'One column',
  oneColumnHint: 'To start with, when more follow later',
  narrowWide: 'One third and two thirds',
  wideNarrow: 'Two thirds and one third',
  threeColumns: 'Three equal columns',
  wideMiddle: 'Three columns, the middle one wide',
  stacks: 'Below each other on phones',
  stacksHint: 'Without this they stay beside each other on narrow screens, too.',
  column: 'Column',
  columnHint: 'One more column beside this one',
  addColumn: 'Add a column',
  columnWidth: 'Width',
  columnWidthHint: 'A part such as 50%, or a size such as 20rem. Empty shares the space equally.',

  separator: 'Line',
  separatorHint: 'Shows where one part ends and the next begins',
  separatorWords: 'separator divider horizontal rule hr',
  look: 'Look',
  lookWide: 'Whole width',
  lookDots: 'Dots',
  lookCropped: 'Cut off at the edges',
  lineElement: 'What it is on the page',
  lineElementRule: 'A line that divides the text',
  lineElementPlain: 'Only decoration',

  spacer: 'Space',
  spacerHint: 'Empty space between two blocks',
  spacerWords: 'spacer gap margin blank',
  spacerHandle: 'Size of the space',

  more: 'Read more',
  moreHint: 'Lists of posts show only what stands above it',
  moreWords: 'excerpt teaser cut',
  moreText: 'Words of the link',
  moreTextHint: 'Empty uses the words of your site.',
  noTeaser: 'Leave out the beginning on the page of the post',
  noTeaserHint: 'Somebody who follows the link sees only what stands below this block.',

  pageBreak: 'Page break',
  pageBreakHint: 'Splits a long post into several pages',
  pageBreakWords: 'nextpage pagination split',

  accordion: 'Accordion',
  accordionHint: 'Titles that open and close the text below them',
  accordionWords: 'faq questions answers collapse toggle',
  accordionItem: 'Accordion entry',
  accordionItemHint: 'One more title with its text',
  accordionHeading: 'Title',
  accordionPanel: 'Text of the entry',
  addItem: 'Add an entry',
  titleLevel: 'Level of the titles',
  headingOf: (level) => `Heading ${level}`,
  autoclose: 'Only one is open at a time',
  autocloseHint: 'Opening one closes the others.',
  showIcon: 'Show a sign beside the titles',
  iconSide: 'Side of the sign',
  iconLeft: 'Before the title',
  iconRight: 'Behind the title',
  isOpen: 'Open from the start',

  tabs: 'Tabs',
  tabsHint: 'Several texts in the same place, one at a time',
  tabsWords: 'tabbed switch',
  tabList: 'Names of the tabs',
  tabPanels: 'Contents of the tabs',
  tab: 'Tab',
  tabHint: 'One more tab',
  tabName: 'Name of the tab',
  tabNameOf: (place, total) => `Name of tab ${place} of ${total}`,
  addTab: 'Add a tab',
  removeTab: 'Remove this tab',

  textColumns: 'Text in columns',
  textColumnsHint: 'From an older version. Turn it into columns to change it.',
}
