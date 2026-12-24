import { closeBlock, openBlock, type Attributes, type Block, type BlockType } from '@openprim/blocks'
import {
  accordionHeading, accordionItem, accordionPanel, column, columns, group, separator, spacer, tabList, tabPanel, tabPanels,
} from '@openprim/blocks/layout'
import { paragraph, quote } from '@openprim/blocks/text'
import { INTO_BOXES } from '../editing/boxes'
import { sharedValues } from '../text/turns'
import type { EditorBlock } from '../types'

/* New blocks as WordPress saves them, and what the blocks for layout can become. */

/** A new block. */
export const make = (type: BlockType, children: readonly Block[] = [], values: Attributes = {}, fields: Readonly<Record<string, string>> = {}): Block =>
  closeBlock(type, { values, fields, children })

const line = (content = ''): Block => make(paragraph, [], {}, { content })

export const LAYOUTS = {
  group: { type: 'constrained' },
  row: { type: 'flex', flexWrap: 'nowrap' },
  stack: { type: 'flex', orientation: 'vertical' },
  grid: { type: 'grid' },
} as const satisfies Readonly<Record<string, Attributes>>

export type GroupKind = keyof typeof LAYOUTS

/** Which of the four a group is, whatever else its layout says. */
export function kindOf({ layout }: Attributes): GroupKind {
  const { type, orientation }: Attributes = typeof layout === 'object' && layout !== null && !Array.isArray(layout) ? (layout as Attributes) : {}
  if (type === 'grid') return 'grid'
  if (type !== 'flex') return 'group'
  return orientation === 'vertical' ? 'stack' : 'row'
}

/** Empty columns. One without a width shares the space with the others. */
export const newColumns = (...widths: readonly (string | null)[]): Block[] => widths.map((width) => make(column, [], width === null ? {} : { width }))

export const newItem = (): Block => make(accordionItem, [make(accordionHeading, [], {}, { title: '' }), make(accordionPanel, [line()])])

export const newPanel = (): Block[] => [line()]

export const newTabs = (): Block[] => [
  make(tabList, [], { tabs: [{ label: '' }, { label: '' }] }),
  make(tabPanels, [make(tabPanel, newPanel()), make(tabPanel, newPanel())]),
]

type Turn = (block: Block, count?: number) => readonly Block[] | null

/** Alone, a block does not become what it already is. */
const unlessAlone = (type: BlockType, turn: Turn): Turn => (block, count = 1) => (block.name === type.name && count < 2 ? null : turn(block, count))

/** The settings of a row that columns have, too. Its layout means nothing there. */
const valuesOfRow = (row: Block): Attributes => sharedValues({ name: row.name, values: openBlock(group, row)?.values ?? {} }, columns)

const TURNS = {
  ...INTO_BOXES,
  'core/group': unlessAlone(group, INTO_BOXES['core/group']),
  // What stands beside each other in a row stays there, in a column for each block.
  'core/columns': unlessAlone(columns, (block, count) => (
    block.name === group.name && kindOf(block.attributes) === 'row' && block.children.length > 0
      ? [make(columns, block.children.map((child) => make(column, [child])), valuesOfRow(block))]
      : INTO_BOXES['core/columns'](block, count)
  )),
  'core/cover': (block) => [{
    name: 'core/cover',
    attributes: { dimRatio: 50 },
    parts: [
      '\n<div class="wp-block-cover"><span aria-hidden="true" class="wp-block-cover__background has-background-dim"></span><div class="wp-block-cover__inner-container">',
      null,
      '</div></div>\n',
    ],
    children: [block],
  }],
  // WordPress offers it for several blocks only.
  'core/quote': (block, count = 1) => (count > 1 ? [make(quote, [block])] : null),
  'core/separator': () => [make(separator)],
  'core/spacer': () => [make(spacer)],
} satisfies Readonly<Record<string, Turn>>

/** What one kind of block can become, by the short names of the others. */
export const turnsInto = (...names: readonly string[]): NonNullable<EditorBlock['turnsInto']> => (
  Object.fromEntries(Object.entries<Turn>(TURNS).filter(([name]) => names.includes(name.replace('core/', ''))))
)

/** The old columns hold only text, and each becomes a column of today with a paragraph. */
export const fromTextColumns: NonNullable<EditorBlock['turnsInto']> = {
  'core/details': INTO_BOXES['core/details'],
  'core/group': INTO_BOXES['core/group'],
  'core/columns': ({ parts }) => {
    // Never part of the page, so nothing in it loads or runs.
    const template = document.createElement('template')
    template.innerHTML = parts.join('')
    const texts = [...template.content.querySelectorAll('.wp-block-column > p')]
    return texts.length > 0 ? [make(columns, texts.map((text) => make(column, [line(text.innerHTML)])))] : null
  },
}
