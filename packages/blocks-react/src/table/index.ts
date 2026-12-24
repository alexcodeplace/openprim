import { button, buttons, table } from '@openprim/blocks/table'
import { box, INTO_BOXES } from '../editing/boxes'
import type { EditorBlock } from '../types'
import { fromTable } from './foreign'
import { ButtonIcon, ButtonsIcon, OutlineButtonIcon, TableIcon } from './icons'
import { buttonKeys, tableKeys } from './keys'
import { tableNode } from './node'
import { tableSize } from './size'
import { englishTexts, type TableBlockTexts } from './texts'
import { buttonSettings, buttonsToolbar, buttonToolbar, tableSettings, tableToolbar } from './tools'

export type { TableBlockTexts } from './texts'

/** The blocks for tables and buttons. `texts` has your own words for them. They need nothing from the app, and find pages with its `findLinks`. */
export function tableBlocks(texts: Partial<TableBlockTexts> = {}): EditorBlock[] {
  const words: TableBlockTexts = { ...englishTexts, ...texts }
  return [
    {
      type: table,
      fields: { caption: { title: words.caption } },
      choices: [{ key: 'table', title: words.table, hint: words.tableHint, words: words.tableWords, icon: TableIcon }],
      node: tableNode(words.caption),
      styles: [{ name: 'stripes', title: words.stripes }],
      Toolbar: tableToolbar(words),
      Settings: tableSettings(words),
      turnsInto: INTO_BOXES,
      extensions: [tableKeys, tableSize(words)],
      fromElement: fromTable,
    },
    {
      type: buttons,
      choices: [{ key: 'buttons', title: words.buttons, hint: words.buttonsHint, words: words.buttonsWords, icon: ButtonsIcon }],
      Toolbar: buttonsToolbar(words),
      turnsInto: INTO_BOXES,
      extensions: [buttonKeys],
    },
    {
      type: button,
      fields: { text: { title: words.buttonText, splits: true, noLinks: true } },
      choices: [
        { key: 'button', title: words.button, hint: words.buttonHint, words: words.buttonWords, icon: ButtonIcon },
        { key: 'outline-button', title: words.outlineButton, hint: words.outlineButtonHint, words: words.buttonWords, icon: OutlineButtonIcon, values: { className: 'is-style-outline' } },
      ],
      styles: [{ name: 'fill', title: words.lookFilled }, { name: 'outline', title: words.lookOutline }],
      Toolbar: buttonToolbar(words),
      Settings: buttonSettings(words),
      turnsInto: {
        ...INTO_BOXES,
        'core/buttons': (block) => [box('core/buttons', {}, '<div class="wp-block-buttons">', '</div>', [block])],
      },
    },
  ]
}
