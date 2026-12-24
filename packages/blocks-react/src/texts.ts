import type { BlockGroup } from '@openprim/blocks'

/** The words of the editor. A group of blocks has its own. */
export interface BlockEditorTexts {
  /** The bar along the top, and what is in it. `field` is the `aria-label` of the editor. */
  tools(field: string): string
  addBlock: string
  undo: string
  redo: string
  overview: string
  outline: string
  settings: string
  codeOfText: string
  visual: string
  close: string
  cancel: string
  apply: string
  /** Shown in the empty line somebody writes in, and in an empty block that holds others. */
  write: string
  addHere: string
  /** Under the text. */
  keysHint: string
  /** The page around the text. Escape goes there, and Tab goes on from there. */
  frame(field: string): string
  /** The first stop before the text. It leads to the bar at the block. */
  toTools: string
  /** The list of all keys, and what stands in it besides the names of buttons. */
  shortcuts: string
  headingOf(level: number): string
  plainText: string
  hardSpace: string
  nextPart: string
  partBefore: string
  selectMore: string
  selectOver: string
  leaveText: string
  closeOthers: string

  /** The list of blocks. */
  blocks: string
  searchBlocks: string
  noBlocks: string
  results(count: number): string
  /** Read out with the number of blocks in the list that "/" opens. */
  listHint: string
  addBetween: string
  allBlocks: string
  groups: { readonly [group in BlockGroup]: string }
  patterns: string

  /** The bar at a block. */
  blockTools(name: string): string
  turnInto(name: string): string
  selectAround(name: string): string
  drag: string
  moveUp: string
  moveDown: string
  moreActions: string
  copy: string
  cut: string
  repeat: string
  addBefore: string
  addAfter: string
  group: string
  ungroup: string
  editCode: string
  remove: string
  severalBlocks(count: number): string
  copyStyles: string
  pasteStyles: string
  look: string
  /** Behind the name of a button that is off, as in "Move up: it is the first block". */
  isFirst: string
  isLast: string
  isLocked: string
  isPart: string

  lock: string
  lockMove: string
  lockRemove: string
  lockInside: string
  rename: string
  blockName: string
  blockNameHint: string
  hide: string
  hideEverywhere: string
  hideOnDesktop: string
  hideOnTablet: string
  hideOnMobile: string
  hideHint: string
  /** Shown at a block that visitors do not see, or not on every screen. */
  hidden: string

  createPattern: string
  patternTitle: string
  patternTitleMissing: string
  patternCategories: string
  patternCategoriesHint: string
  patternSynced: string
  patternSyncedHint: string
  patternFailed: string
  /** A block that stands for a pattern of the app. */
  syncedPattern: string
  detachPattern: string

  /** A block that the editor cannot open. */
  closedBlock(name: string): string
  closedHint: string
  /** A block whose markup does not fit its settings. */
  brokenBlock(name: string): string
  brokenHint: string
  repair: string
  compare: string
  compareNow: string
  compareRepaired: string
  makeHtml: string
  makeBlocks: string
  /** HTML that is in no block. */
  looseHtml: string
  /** In the place of a preview: the page shows nothing there, or the app gave no answer. */
  previewEmpty: string
  previewFailed: string
  previewAgain: string

  bold: string
  italic: string
  link: string
  moreFormatting: string
  strikethrough: string
  inlineCode: string
  subscript: string
  superscript: string
  highlight: string
  keyboardKey: string

  linkAddress: string
  linkHint: string
  linkWrong: string
  linkWords: string
  linkNewTab: string
  linkSearching: string
  linkNothing: string
  linkFailed: string
  linkFound(count: number): string
  /** Menus, users and other records of the app. */
  recordTyped(typed: string): string
  recordsFailed: string
  recordsFound(count: number): string
  removeRecord(title: string): string
  removeLink: string
  textColor: string
  backgroundColor: string
  removeHighlight: string

  codeOfBlock(name: string): string
  code: string

  overviewEmpty: string
  /** The name of a line in the overview. */
  overviewLine(name: string, place: number, total: number, level: number): string
  openLine(name: string): string
  closeLine(name: string): string
  noHeadings: string
  headingLevel(level: number): string
  emptyHeading: string
  wordCount(count: number): string
  readingTime(minutes: number): string
  nothingSelected: string
  noSettings: string

  /** The shared settings. */
  alignment: string
  alignNone: string
  alignLeft: string
  alignCenter: string
  alignRight: string
  alignWide: string
  alignFull: string
  textAlignment: string
  textAlignLeft: string
  textAlignCenter: string
  textAlignRight: string
  colors: string
  background: string
  gradient: string
  linkColor: string
  ownColor: string
  noColor: string
  typography: string
  fontSize: string
  fontFamily: string
  fontWeight: string
  fontStyle: string
  lineHeight: string
  letterSpacing: string
  decoration: string
  letterCase: string
  underlined: string
  crossedOut: string
  upperCase: string
  lowerCase: string
  capitalized: string
  slanted: string
  upright: string
  spacing: string
  padding: string
  margin: string
  blockGap: string
  sideTop: string
  sideRight: string
  sideBottom: string
  sideLeft: string
  border: string
  borderColor: string
  borderStyle: string
  borderWidth: string
  borderRadius: string
  solid: string
  dashed: string
  dotted: string
  shadow: string
  dimensions: string
  width: string
  height: string
  minWidth: string
  minHeight: string
  aspectRatio: string
  layout: string
  contentWidth: string
  contentSize: string
  wideSize: string
  justify: string
  justifyStart: string
  justifyCenter: string
  justifyEnd: string
  justifyBetween: string
  orientation: string
  horizontal: string
  vertical: string
  wrap: string
  columns: string
  columnWidth: string
  advanced: string
  anchor: string
  anchorHint: string
  extraClass: string
  extraClassHint: string
  ariaLabel: string
  ariaLabelHint: string
  standard: string
  ownValue: string
  sizeHint: string

  /** What a screen reader says after something happened. */
  saidAdded(name: string): string
  saidRemoved(name: string): string
  saidRepeated(name: string): string
  saidCopied(name: string): string
  saidCut(name: string): string
  saidCopyFailed: string
  saidMovedUp(name: string, place: number, total: number): string
  saidMovedDown(name: string, place: number, total: number): string
  saidMovedOut(name: string, box: string): string
  saidStuckUp(name: string): string
  saidStuckDown(name: string): string
  saidSelected(name: string): string
  saidTurnedInto(name: string): string
  saidGrouped: string
  saidUngrouped: string
  saidUploading: string
  saidUploadFailed: string
  saidUndone: string
  saidRedone: string
  saidOn(name: string): string
  saidOff(name: string): string
  saidStylesCopied(name: string): string
  saidStylesPasted(name: string): string
  saidNoStyles: string
  saidPasteFailed: string
  saidRenamed(name: string): string
  saidNameGone: string
  saidLocked: string
  saidPart(name: string): string
  saidStays: string
  saidCodeShown: string
  saidTextShown: string
  saidPatternAdded(title: string): string
  saidDetached: string
  saidDetachFailed: string
}

const TEXTS: BlockEditorTexts = {
  tools: (field) => `${field} tools`,
  addBlock: 'Add a block',
  undo: 'Undo',
  redo: 'Redo',
  overview: 'Overview',
  outline: 'Outline',
  settings: 'Settings',
  codeOfText: 'Edit as code',
  visual: 'Back to the visual editor',
  close: 'Close',
  cancel: 'Cancel',
  apply: 'Apply',
  write: 'Write, or type / to add a block',
  addHere: 'Add a block here',
  keysHint: 'Type / in an empty line to add a block. Alt + F10 goes to the tools of the block. Escape leaves the text, and Enter comes back to it. Shift + Alt + H shows all keys.',
  frame: (field) => `${field}: page`,
  toTools: 'Tools of the block',
  shortcuts: 'Keys',
  headingOf: (level) => `Heading ${level}`,
  plainText: 'Plain text',
  hardSpace: 'Space that keeps two words in one line',
  nextPart: 'Next part of the editor',
  partBefore: 'Part of the editor before',
  selectMore: 'Select the text, then all blocks',
  selectOver: 'Select over several blocks',
  leaveText: 'Leave the text',
  closeOthers: 'Close all other lines of the overview',

  blocks: 'Blocks',
  searchBlocks: 'Search blocks',
  noBlocks: 'No block with this name.',
  results: (count) => (count === 0 ? 'No block found.' : count === 1 ? '1 block found.' : `${count} blocks found.`),
  listHint: 'Go through them with the arrow keys, and add one with Enter.',
  addBetween: 'Add a block between these two',
  allBlocks: 'All blocks',
  groups: { text: 'Text', media: 'Media', layout: 'Layout', table: 'Tables', embed: 'From other sites', dynamic: 'From your site' },
  patterns: 'Patterns',

  blockTools: (name) => `Tools for this block: ${name}`,
  turnInto: (name) => `${name}: turn into another block`,
  selectAround: (name) => `Select what is around it: ${name}`,
  drag: 'Drag to move, click to select',
  moveUp: 'Move up',
  moveDown: 'Move down',
  moreActions: 'More actions',
  copy: 'Copy',
  cut: 'Cut',
  repeat: 'Duplicate',
  addBefore: 'Add before',
  addAfter: 'Add after',
  group: 'Group',
  ungroup: 'Ungroup',
  editCode: 'Edit as code',
  remove: 'Delete',
  severalBlocks: (count) => `${count} blocks`,
  copyStyles: 'Copy the look',
  pasteStyles: 'Paste the look',
  look: 'Look',
  isFirst: 'it is the first block',
  isLast: 'it is the last block',
  isLocked: 'it is locked',
  isPart: 'the block around it needs it here',

  lock: 'Lock',
  lockMove: 'Keep it in its place',
  lockRemove: 'Keep it from being deleted',
  lockInside: 'Do both for all blocks in it',
  rename: 'Rename',
  blockName: 'Name',
  blockNameHint: 'Only shown in the overview. Leave it empty for the usual name.',
  hide: 'Hide',
  hideEverywhere: 'Everywhere',
  hideOnDesktop: 'On large screens',
  hideOnTablet: 'On tablets',
  hideOnMobile: 'On phones',
  hideHint: 'You still see the block here.',
  hidden: 'Hidden',

  createPattern: 'Keep as a pattern',
  patternTitle: 'Name',
  patternTitleMissing: 'Enter a name.',
  patternCategories: 'Categories',
  patternCategoriesHint: 'Separate several with commas.',
  patternSynced: 'Change it everywhere at once',
  patternSyncedHint: 'All places that use the pattern show the same.',
  patternFailed: 'The pattern was not saved. Try again.',
  syncedPattern: 'Shared pattern',
  detachPattern: 'Make it a copy of its own',

  closedBlock: (name) => `Block that stays as it is: ${name}`,
  closedHint: 'This editor cannot open the block. You can move it, copy it, delete it, or edit its code.',
  brokenBlock: (name) => `Block with an error: ${name}`,
  brokenHint: 'What it says does not fit its settings. It is saved as it is until you choose something.',
  repair: 'Repair',
  compare: 'Compare',
  compareNow: 'Now',
  compareRepaired: 'Repaired',
  makeHtml: 'Turn into HTML',
  makeBlocks: 'Turn into blocks',
  looseHtml: 'HTML without a block',
  previewEmpty: 'The page shows nothing here right now.',
  previewFailed: 'The preview did not load. The block itself is fine.',
  previewAgain: 'Try again',

  bold: 'Bold',
  italic: 'Italic',
  link: 'Link',
  moreFormatting: 'More formatting',
  strikethrough: 'Strikethrough',
  inlineCode: 'Inline code',
  subscript: 'Subscript',
  superscript: 'Superscript',
  highlight: 'Highlight',
  keyboardKey: 'Keyboard key',

  linkAddress: 'Address or search',
  linkHint: 'Paste an address, or type words to find a page.',
  linkWrong: 'Enter an address such as example.com/page, or choose a page from the list.',
  linkWords: 'Words to show',
  linkNewTab: 'Open in a new tab',
  linkSearching: 'Searching',
  linkNothing: 'Nothing found.',
  linkFailed: 'The search did not work. You can still enter an address.',
  linkFound: (count) => (count === 1 ? '1 page found' : `${count} pages found`),
  recordTyped: (typed) => `Use “${typed}”`,
  recordsFailed: 'The search did not work.',
  recordsFound: (count) => `${count} found`,
  removeRecord: (title) => `Remove ${title}`,
  removeLink: 'Remove link',
  textColor: 'Text color',
  backgroundColor: 'Background color',
  removeHighlight: 'Remove highlight',

  codeOfBlock: (name) => `Code of this block: ${name}`,
  code: 'Code',

  overviewEmpty: 'There are no blocks yet.',
  overviewLine: (name, place, total, level) => `${name}, ${place} of ${total}, level ${level}`,
  openLine: (name) => `Open ${name}`,
  closeLine: (name) => `Close ${name}`,
  noHeadings: 'There are no headings yet.',
  headingLevel: (level) => `Level ${level}`,
  emptyHeading: 'Empty heading',
  wordCount: (count) => (count === 1 ? '1 word' : `${count} words`),
  readingTime: (minutes) => (minutes === 1 ? '1 minute to read' : `${minutes} minutes to read`),
  nothingSelected: 'Select a block to see its settings.',
  noSettings: 'This block has no settings.',

  alignment: 'Alignment',
  alignNone: 'None',
  alignLeft: 'Left',
  alignCenter: 'Center',
  alignRight: 'Right',
  alignWide: 'Wide',
  alignFull: 'Full width',
  textAlignment: 'Text alignment',
  textAlignLeft: 'Left',
  textAlignCenter: 'Center',
  textAlignRight: 'Right',
  colors: 'Colors',
  background: 'Background',
  gradient: 'Gradient',
  linkColor: 'Links',
  ownColor: 'Own color',
  noColor: 'None',
  typography: 'Letters',
  fontSize: 'Size',
  fontFamily: 'Font',
  fontWeight: 'Weight',
  fontStyle: 'Style',
  lineHeight: 'Line height',
  letterSpacing: 'Letter spacing',
  decoration: 'Decoration',
  letterCase: 'Letter case',
  underlined: 'Underlined',
  crossedOut: 'Crossed out',
  upperCase: 'All capitals',
  lowerCase: 'All small',
  capitalized: 'First letters',
  slanted: 'Italic',
  upright: 'Upright',
  spacing: 'Space',
  padding: 'Inside',
  margin: 'Outside',
  blockGap: 'Between blocks',
  sideTop: 'top',
  sideRight: 'right',
  sideBottom: 'bottom',
  sideLeft: 'left',
  border: 'Border',
  borderColor: 'Color',
  borderStyle: 'Style',
  borderWidth: 'Width',
  borderRadius: 'Round corners',
  solid: 'Solid',
  dashed: 'Dashed',
  dotted: 'Dotted',
  shadow: 'Shadow',
  dimensions: 'Dimensions',
  width: 'Width',
  height: 'Height',
  minWidth: 'Minimum width',
  minHeight: 'Minimum height',
  aspectRatio: 'Aspect ratio',
  layout: 'Layout',
  contentWidth: 'Blocks inside use the width of the text',
  contentSize: 'Width of the text',
  wideSize: 'Width of wide blocks',
  justify: 'Placement',
  justifyStart: 'Start',
  justifyCenter: 'Center',
  justifyEnd: 'End',
  justifyBetween: 'Space between',
  orientation: 'Direction',
  horizontal: 'In a row',
  vertical: 'One below the other',
  wrap: 'Wrap to more lines',
  columns: 'Columns',
  columnWidth: 'Least width of a column',
  advanced: 'Advanced',
  anchor: 'Anchor',
  anchorHint: 'A word without spaces. A link can end with # and this word to lead here.',
  extraClass: 'CSS classes',
  extraClassHint: 'Separate several with spaces.',
  ariaLabel: 'Name for screen readers',
  ariaLabelHint: 'Nobody sees it. Use it when the page has several parts of the same kind.',
  standard: 'Standard',
  ownValue: 'Own value',
  sizeHint: 'A number with a unit, such as 16px or 1.5rem.',

  saidAdded: (name) => `${name} added.`,
  saidRemoved: (name) => `${name} deleted.`,
  saidRepeated: (name) => `${name} duplicated.`,
  saidCopied: (name) => `${name} copied.`,
  saidCut: (name) => `${name} cut.`,
  saidCopyFailed: 'The browser did not allow copying.',
  saidMovedUp: (name, place, total) => `${name} moved up, now ${place} of ${total}.`,
  saidMovedDown: (name, place, total) => `${name} moved down, now ${place} of ${total}.`,
  saidMovedOut: (name, box) => `${name} moved out of ${box}.`,
  saidStuckUp: (name) => `${name} cannot move further up.`,
  saidStuckDown: (name) => `${name} cannot move further down.`,
  saidSelected: (name) => `${name} selected.`,
  saidTurnedInto: (name) => `Turned into ${name}.`,
  saidGrouped: 'Grouped.',
  saidUngrouped: 'Ungrouped.',
  saidUploading: 'Uploading.',
  saidUploadFailed: 'The upload did not work.',
  saidUndone: 'Undone.',
  saidRedone: 'Done again.',
  saidOn: (name) => `${name} on.`,
  saidOff: (name) => `${name} off.`,
  saidStylesCopied: (name) => `Look of ${name} copied.`,
  saidStylesPasted: (name) => `Look pasted to ${name}.`,
  saidNoStyles: 'There is no block in the clipboard to take the look from.',
  saidPasteFailed: 'The browser did not allow pasting.',
  saidRenamed: (name) => `Name changed to ${name}.`,
  saidNameGone: 'Name removed.',
  saidLocked: 'A lock keeps this block as it is.',
  saidPart: (name) => `${name} stays, because the block around it needs it.`,
  saidStays: 'No block can hold this, so it stays as it is.',
  saidCodeShown: 'Code shown.',
  saidTextShown: 'Text shown.',
  saidPatternAdded: (title) => `Pattern ${title} saved.`,
  saidDetached: 'Now a copy of its own.',
  saidDetachFailed: 'The app did not give the content of the pattern.',
}

export const textsFor = (own?: Partial<BlockEditorTexts>): BlockEditorTexts => ({ ...TEXTS, ...own })