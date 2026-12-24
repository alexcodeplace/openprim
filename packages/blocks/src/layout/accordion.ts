import { element, onlyElement, onlyElements, readClasses, readMarkup } from '../html/index.js'
import { pick, readSupports, writeSupports } from '../supports/index.js'
import { dress } from '../text/settings.js'
import type { Attributes, BlockType } from '../types.js'
import { box } from './box.js'

const TITLE = 'wp-block-accordion-heading__toggle-title'

const tagOf = ({ level }: Attributes): string => (typeof level === 'number' && [1, 2, 3, 4, 5, 6].includes(level) ? `h${level}` : 'h3')

export const accordion = box({
  name: 'core/accordion',
  defaults: { iconPosition: 'right', showIcon: true, autoclose: false, headingLevel: 3 },
  order: ['iconPosition', 'showIcon', 'autoclose', 'headingLevel', 'levelOptions'],
  supports: ['align', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  alignments: ['wide', 'full'],
  children: ['core/accordion-item'],
  own: () => ({ role: 'group', class: 'wp-block-accordion' }),
})

export const accordionItem = box({
  name: 'core/accordion-item',
  defaults: { openByDefault: false },
  order: ['openByDefault'],
  supports: ['className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  children: ['core/accordion-heading', 'core/accordion-panel'],
  parents: ['core/accordion'],
  own: ({ openByDefault }) => ({ class: `wp-block-accordion-item${openByDefault === true ? ' is-open' : ''}` }),
})

export const accordionHeading: BlockType = {
  name: 'core/accordion-heading',
  group: 'layout',
  defaults: { openByDefault: false, iconPosition: 'right', showIcon: true },
  order: ['openByDefault', 'level', 'iconPosition', 'showIcon'],
  fields: ['title'],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow'],
  parents: ['core/accordion-item'],
  read(block) {
    const heading = onlyElement(readMarkup(block.parts))
    const button = heading && onlyElement(heading.nodes)
    const title = button && onlyElements(button.nodes)?.find(({ attributes }) => readClasses(attributes.class).includes(TITLE))
    if (!heading || !title || title.inner === null) return null
    return { values: readSupports(this.supports, block.attributes, heading), fields: { title: title.inner }, children: [] }
  },
  write({ values, fields }) {
    const side = values.iconPosition === 'left' ? 'left' : 'right'
    const hasIcon = values.showIcon !== false
    const title = element('span', { class: TITLE }, fields.title)
    const icon = hasIcon ? element('span', { class: 'wp-block-accordion-heading__toggle-icon', 'aria-hidden': 'true' }, '+') : ''
    const padded = writeSupports(['spacing'], pick(values, 'spacing', (name) => name === 'padding'), { type: 'button', class: 'wp-block-accordion-heading__toggle' })
    const button = element('button', padded, side === 'left' ? icon + title : title + icon)
    const own = { class: `wp-block-accordion-heading${hasIcon ? ` has-icon has-icon-${side}` : ''}` }
    return { attributes: values, parts: [element(tagOf(values), dress(this, pick(values, 'spacing', (name) => name !== 'padding'), own), button)] }
  },
}

export const accordionPanel = box({
  name: 'core/accordion-panel',
  defaults: { templateLock: false },
  order: ['templateLock'],
  supports: ['className', 'color', 'typography', 'spacing', 'border', 'shadow', 'layout'],
  children: 'any',
  parents: ['core/accordion-item'],
  own: () => ({ role: 'region', class: 'wp-block-accordion-panel' }),
})
