import { element, onlyElement, onlyElements, readMarkup, type TagAttributes } from '../html/index.js'
import { markerValues, pick, readSupports, valueAt, writeSupports } from '../supports/index.js'
import { dress } from '../text/settings.js'
import type { Attributes, BlockType, Json, Support } from '../types.js'
import { box } from './box.js'

export const tabs = box({
  name: 'core/tabs',
  defaults: { activeTabIndex: 0 },
  order: ['activeTabIndex', 'editorActiveTabIndex'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  alignments: ['left', 'center', 'right', 'wide', 'full'],
  sizes: ['minWidth'],
  children: ['core/tab-list', 'core/tab-panels'],
  own: () => ({ class: 'wp-block-tabs' }),
})

const labelsOf = ({ tabs: list }: Attributes): string[] => (
  Array.isArray(list) ? list.map((tab: Json) => valueAt({ tab }, 'tab', 'label')).map((label) => (typeof label === 'string' ? label : '')) : []
)

const ON_LIST = { supports: ['ariaLabel', 'className', 'typography', 'spacing', 'shadow', 'layout'] } satisfies { supports: Support[] }

/** Colors, lines and padding stand on every button. */
function buttonOf(values: Attributes): TagAttributes {
  const colored = writeSupports(['color'], values, { class: undefined, style: undefined, type: 'button', role: 'tab' })
  return writeSupports(['border', 'spacing'], pick(values, 'spacing', (name) => name === 'padding'), colored)
}

/** The buttons. `tabs` has their labels as HTML, and only the markup says it. The first button opens the first panel. */
export const tabList: BlockType = {
  name: 'core/tab-list',
  group: 'layout',
  defaults: { tabs: [] },
  order: [],
  fields: [],
  supports: ['ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  parents: ['core/tabs'],
  read(block) {
    const list = onlyElement(readMarkup(block.parts))
    const buttons = list && onlyElements(list.nodes)
    if (!list || !buttons || buttons.some(({ inner }) => inner === null)) return null
    const values = readSupports(this.supports, markerValues(block.attributes, ['tabs']), list)
    return { values: { ...values, tabs: buttons.map(({ inner }) => ({ label: inner })) }, fields: {}, children: [] }
  },
  write({ values }) {
    const buttons = labelsOf(values).map((label) => element('button', buttonOf(values), label)).join('')
    const own = { role: 'tablist', 'aria-label': undefined, class: 'wp-block-tab-list' }
    return {
      attributes: markerValues(values, ['tabs']),
      parts: [element('div', dress(ON_LIST, pick(values, 'spacing', (name) => name !== 'padding'), own), buttons)],
    }
  },
}

export const tabPanels = box({
  name: 'core/tab-panels',
  defaults: {},
  order: [],
  supports: ['className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  sizes: ['minHeight'],
  children: ['core/tab-panel'],
  parents: ['core/tabs'],
  own: () => ({ class: 'wp-block-tab-panels' }),
})

export const tabPanel = box({
  name: 'core/tab-panel',
  defaults: { label: '' },
  order: ['label'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  children: 'any',
  parents: ['core/tab-panels'],
  tag: () => 'section',
  own: () => ({ role: 'tabpanel', tabindex: '0', class: 'wp-block-tab-panel' }),
})
