import { element, onlyElement, readClasses, readMarkup, type HtmlElement, type TagAttributes } from '../html/index.js'
import { markerValues, pick, readSupports, valueAt } from '../supports/index.js'
import { dress, olderSettings } from '../text/settings.js'
import type { Attributes, Block, BlockType, Json, Support } from '../types.js'
import { isButtonAddress } from './address.js'
import { customFontSize } from './buttons.js'

const ON_BOX = { supports: ['anchor', 'className', 'typography', 'dimensions'] } satisfies { supports: Support[] }
const ON_LINK = { supports: ['textAlign', 'color', 'typography', 'spacing', 'border', 'shadow'] } satisfies { supports: Support[] }

/** What only the markup says: the attribute of the link, and the name of the value. */
const IN_MARKUP = [['href', 'url'], ['title', 'title'], ['target', 'linkTarget'], ['rel', 'rel']] as const

/** What older versions had beside `style`, where it stands in it today, and the unit of its numbers. */
const OLDER = [
  ['customTextColor', 'color', 'text', ''],
  ['customBackgroundColor', 'color', 'background', ''],
  ['customGradient', 'color', 'gradient', ''],
  ['borderRadius', 'border', 'radius', 'px'],
  ['width', 'dimensions', 'width', '%'],
] as const

/** WordPress writes these on both elements. */
const ON_BOTH = ['textColumns', 'textIndent', 'textShadow']

/** The width stands only in the marker. */
const withoutWidth = (values: Attributes): Attributes => pick(values, 'dimensions', (name) => name !== 'width')
const forBox = (values: Attributes): Attributes => pick(
  withoutWidth(markerValues(values, ['fontFamily', 'fontSize', 'fitText'])),
  'typography', (name) => name === 'writingMode' || ON_BOTH.includes(name),
)
const forLink = (values: Attributes): Attributes => pick(markerValues(values, ['fitText']), 'typography', (name) => name !== 'writingMode')

const tagOf = ({ tagName }: Attributes): string => (tagName === 'button' ? 'button' : 'a')

/** `null` also for an address that is not written again, so that nobody loses it without a word. */
function partsOf(block: Block): { readonly box: HtmlElement; readonly link: HtmlElement; readonly text: string } | null {
  const box = onlyElement(readMarkup(block.parts))
  const link = box?.name === 'div' ? onlyElement(box.nodes) : null
  if (link?.name === 'a' && link.attributes.href && !isButtonAddress(link.attributes.href)) return null
  return box && link?.name === tagOf(block.attributes) && link.inner !== null ? { box, link, text: link.inner } : null
}

const inMarkup = ({ attributes }: HtmlElement): Attributes => (
  Object.fromEntries(IN_MARKUP.flatMap(([attribute, name]) => (attributes[attribute] ? [[name, attributes[attribute]]] : [])))
)

const text = (value: Json | undefined): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

function linkOf(values: Attributes): TagAttributes {
  const isLink = tagOf(values) === 'a'
  const url = text(values.url)
  return {
    type: isLink ? undefined : text(values.type),
    class: 'wp-block-button__link',
    href: isLink && url !== undefined && isButtonAddress(url) ? url : undefined,
    title: text(values.title),
    target: isLink ? text(values.linkTarget) : undefined,
    rel: isLink ? text(values.rel) : undefined,
  }
}

/** The marker of an older version in the words of today. */
function inStyle(attributes: Attributes): Attributes {
  const style: Record<string, Json> = { ...(attributes.style as Attributes | undefined) }
  for (const [name, group, setting, unit] of OLDER) {
    const value = attributes[name]
    if (value === undefined || value === null) continue
    style[group] = { [setting]: typeof value === 'number' ? `${value}${unit}` : value, ...(style[group] as Attributes | undefined) }
  }
  // A plain 0 stood for a class of its own, too.
  if (valueAt(style, 'border', 'radius') === 0) style.border = { ...(style.border as Attributes), radius: '0px' }
  return { ...markerValues(attributes, OLDER.map(([name]) => name)), ...(Object.keys(style).length > 0 && { style }) }
}

const classesIn = (element: HtmlElement, known: readonly string[]): string => readClasses(element.attributes.class).filter((name) => known.includes(name)).join(' ')

export const button: BlockType = {
  name: 'core/button',
  group: 'table',
  defaults: { tagName: 'a', type: 'button' },
  order: ['tagName', 'type', 'placeholder', 'backgroundColor', 'textColor', 'gradient'],
  fields: ['text'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  // Its width is a step of the theme, which only the editor of this block offers.
  sizes: [],
  parents: ['core/buttons'],
  read(block) {
    if (OLDER.some(([name]) => block.attributes[name] !== undefined)) return null
    const found = partsOf(block)
    return found && {
      values: { ...readSupports(this.supports, block.attributes, found.box), ...inMarkup(found.link) },
      fields: { text: found.text },
      children: [],
    }
  },
  readOlder(block) {
    const found = partsOf(block)
    if (!found) return null
    const { box, link } = found
    const { width } = block.attributes
    const attributes = inStyle(block.attributes)
    const ownBox = { class: `wp-block-button ${classesIn(box, ['has-custom-font-size', 'has-custom-width', `wp-block-button__width-${typeof width === 'number' || typeof width === 'string' ? width : ''}`])}` }
    const ownLink = {
      ...Object.fromEntries(['type', ...IN_MARKUP.map(([name]) => name)].map((name) => [name, link.attributes[name]])),
      class: classesIn(link, ['wp-block-button__link', 'wp-element-button', 'has-custom-font-size', 'no-border-radius']),
    }
    const bare = markerValues(attributes, ['className'])
    // Older versions set the letters on the box.
    const places = [
      [olderSettings(ON_BOX, forBox(attributes), box, ownBox), olderSettings(ON_LINK, forLink(bare), link, ownLink)],
      [
        olderSettings(ON_BOX, withoutWidth(attributes), box, ownBox),
        olderSettings({ supports: ON_LINK.supports.filter((support) => support !== 'typography') }, bare, link, ownLink),
      ],
    ] as const
    for (const [onBox, onLink] of places) {
      if (!onBox || !onLink || onLink.className !== undefined) continue
      const { anchor, className } = onBox
      return {
        values: { ...bare, ...(anchor !== undefined && { anchor }), ...(className !== undefined && { className }), ...inMarkup(link) },
        fields: { text: found.text },
        children: [],
      }
    }
    return null
  },
  write({ values, fields }) {
    const link = dress(ON_LINK, forLink(values), linkOf(values))
    const classes = [link.class, customFontSize(values), 'wp-element-button'].filter(Boolean).join(' ')
    return {
      attributes: markerValues(values, IN_MARKUP.map(([, name]) => name)),
      parts: [element('div', dress(ON_BOX, forBox(values), { class: 'wp-block-button' }), element(tagOf(values), { ...link, class: classes }, fields.text))],
    }
  },
}
