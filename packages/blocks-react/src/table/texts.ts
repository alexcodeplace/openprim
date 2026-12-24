/** The words of the blocks for tables and buttons. */
export interface TableBlockTexts {
  table: string
  tableHint: string
  tableWords: string
  caption: string
  /** Of a new table. */
  size: string
  rows: string
  columns: string
  sizeError(most: number): string
  addTable: string
  rowsAndColumns: string
  addRowAbove: string
  addRowBelow: string
  moveRowUp: string
  moveRowDown: string
  removeRow: string
  addColumnBefore: string
  addColumnAfter: string
  moveColumnBack: string
  moveColumnOn: string
  removeColumn: string
  columnAlignment: string
  header: string
  footer: string
  fixedColumns: string
  fixedColumnsHint: string
  stripes: string

  buttons: string
  buttonsHint: string
  buttonsWords: string
  heights: string
  heightsMiddle: string
  heightsTop: string
  heightsBottom: string
  heightsStretch: string

  button: string
  buttonHint: string
  buttonWords: string
  outlineButton: string
  outlineButtonHint: string
  /** Of an empty button. */
  buttonText: string
  address: string
  look: string
  lookFilled: string
  lookOutline: string
  use: string
  useLink: string
  useForm: string
  useHint: string
  tooltip: string
  tooltipHint: string
  relation: string
  relationHint: string
}

export const englishTexts: TableBlockTexts = {
  table: 'Table',
  tableHint: 'Rows and columns to compare or look things up',
  tableWords: 'grid spreadsheet cells data',
  caption: 'Caption',
  size: 'Size of the table',
  rows: 'Rows',
  columns: 'Columns',
  sizeError: (most) => `Enter a number from 1 to ${most}.`,
  addTable: 'Add table',
  rowsAndColumns: 'Rows and columns',
  addRowAbove: 'Add row above',
  addRowBelow: 'Add row below',
  moveRowUp: 'Move row up',
  moveRowDown: 'Move row down',
  removeRow: 'Delete row',
  addColumnBefore: 'Add column before',
  addColumnAfter: 'Add column after',
  moveColumnBack: 'Move column back',
  moveColumnOn: 'Move column forward',
  removeColumn: 'Delete column',
  columnAlignment: 'Text in this column',
  header: 'Header row',
  footer: 'Footer row',
  fixedColumns: 'Columns of the same width',
  fixedColumnsHint: 'Otherwise the longest words decide.',
  stripes: 'Stripes',

  buttons: 'Buttons',
  buttonsHint: 'One or more buttons that lead somewhere',
  buttonsWords: 'call to action cta link',
  heights: 'Buttons of different heights',
  heightsMiddle: 'Middle',
  heightsTop: 'Top',
  heightsBottom: 'Bottom',
  heightsStretch: 'All as high as the highest',

  button: 'Button',
  buttonHint: 'Another button in this row',
  buttonWords: 'call to action cta link',
  outlineButton: 'Outlined button',
  outlineButtonHint: 'A quieter button beside the main one',
  buttonText: 'Button text',
  address: 'Address of the button',
  look: 'Look',
  lookFilled: 'Filled',
  lookOutline: 'Outlined',
  use: 'What it is',
  useLink: 'A link',
  useForm: 'A button for a script',
  useHint: 'A button for a script has no address.',
  tooltip: 'Tooltip',
  tooltipHint: 'Appears under the mouse. Not everybody can see it.',
  relation: 'Relation of the link',
  relationHint: 'For search engines, for example nofollow.',
}
