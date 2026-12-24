import { decodeAttribute } from '../html/escape.js'
import { element, onlyElements, readClasses, readMarkup, type HtmlElement } from '../html/index.js'
import { readSupports } from '../supports/index.js'
import { dress, olderSettings } from '../text/settings.js'
import type { Attributes, Block, BlockType } from '../types.js'
import { embedServices } from './services.js'

const CAPTION = { class: 'wp-element-caption' }

const textAt = (values: Attributes, name: string): string => {
  const value = values[name]
  return typeof value === 'string' ? value : ''
}

function classesOf(values: Attributes): { readonly class: string } {
  const [type, provider] = [textAt(values, 'type'), textAt(values, 'providerNameSlug')]
  return { class: ['wp-block-embed', ...(type ? [`is-type-${type}`] : []), ...(provider ? [`is-provider-${provider}`, `wp-block-embed-${provider}`] : [])].join(' ') }
}

interface Found {
  readonly box: HtmlElement
  readonly address: string
  readonly caption: string
}

function find(block: Block): Found | null {
  const [box, ...besides] = onlyElements(readMarkup(block.parts) ?? []) ?? []
  const [wrapper, caption, ...others] = (box?.name === 'figure' && besides.length === 0 && onlyElements(box.nodes)) || []
  if (!box || wrapper?.name !== 'div' || others.length > 0 || (caption && caption.name !== 'figcaption')) return null
  if (wrapper.nodes.some(({ kind }) => kind !== 'text') || caption?.inner === null) return null
  // Only the classes are known here, and they are written again.
  if ([wrapper, caption].some((inner) => inner && Object.keys(inner.attributes).some((name) => name !== 'class'))) return null
  return { box, address: decodeAttribute(wrapper.inner ?? '').trim(), caption: caption?.inner ?? '' }
}

const isEmpty = (block: Block): boolean => block.children.length === 0 && block.parts.join('').trim() === ''

/** The service in a name from before, as in `core-embed/youtube`. */
const olderName = ({ open = '' }: Block): string | undefined => /^<!--\s+wp:core-embed\/(\S+)/.exec(open)?.[1]

export const embed: BlockType = {
  name: 'core/embed',
  group: 'embed',
  defaults: { allowResponsive: true, responsive: false, previewable: true },
  fields: ['caption'],
  order: ['url', 'type', 'providerNameSlug', 'allowResponsive', 'responsive', 'previewable'],
  supports: ['align', 'anchor', 'className', 'spacing', 'dimensions'],
  read(block) {
    // The marker does not say all of its settings.
    if (olderName(block) !== undefined) return null
    if (isEmpty(block)) return { values: block.attributes, fields: { caption: '' }, children: [] }
    const found = find(block)
    return found && { values: readSupports(this.supports, block.attributes, found.box), fields: { caption: found.caption }, children: [] }
  },
  readOlder(block) {
    const name = olderName(block)
    const service: Attributes | undefined = name === undefined ? {} : embedServices.get(name)
    if (!service) return null
    const attributes: Attributes = { ...service, ...block.attributes }
    if (isEmpty(block)) return name !== undefined && textAt(attributes, 'url') ? null : { values: attributes, fields: { caption: '' }, children: [] }
    const found = find(block)
    const url = textAt(attributes, 'url') || found?.address
    if (!found || !url || found.address !== url) return null
    const own = classesOf(attributes)
    const classes = new Set(readClasses(found.box.attributes.class))
    // WordPress takes an older name only when the markup names the service, too.
    if (name !== undefined && !readClasses(own.class).every((one) => classes.has(one))) return null
    const values = olderSettings(this, attributes, found.box, own)
    return values && { values: { ...values, url }, fields: { caption: found.caption }, children: [] }
  },
  write({ values, fields }) {
    const url = textAt(values, 'url')
    if (!url) return { attributes: values, parts: [] }
    const address = url.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const wrapper = element('div', { class: 'wp-block-embed__wrapper' }, `\n${address}\n`)
    const caption = fields.caption ? element('figcaption', CAPTION, fields.caption) : ''
    return { attributes: values, parts: [element('figure', dress(this, values, classesOf(values)), wrapper + caption)] }
  },
}
