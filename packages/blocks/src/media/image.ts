import { element, onlyElement, readMarkup, type HtmlElement } from '../html/index.js'
import { cssValue, markerValues, readSupports, writeSupports } from '../supports/index.js'
import type { Attributes, BlockType } from '../types.js'
import { classesOf, focalPosition, idClass, linkAddress, olderContent, outerAttributes, pictureAddress, readFigure, styleOf, textIn, valuesFrom } from './shared.js'

/** What only the markup says. */
const MARKUP = ['url', 'alt', 'title', 'href', 'rel', 'linkClass', 'linkTarget']

export interface Picture {
  readonly figure: HtmlElement
  readonly image: HtmlElement
  readonly values: Attributes
  readonly caption: string
}

/** A picture in its figure, with or without a link around it. */
export function readPicture(element: HtmlElement | null): Picture | null {
  const found = readFigure(element)
  const [first, ...others] = found?.inside ?? []
  const link = first?.name === 'a' ? first : null
  const image = link ? onlyElement(link.nodes) : first
  if (!found || image?.name !== 'img' || others.length > 0) return null
  return {
    figure: found.figure,
    image,
    values: {
      ...valuesFrom(image, { url: 'src', alt: 'alt', title: 'title' }),
      ...valuesFrom(link, { href: 'href', rel: 'rel', linkClass: 'class', linkTarget: 'target' }),
    },
    caption: found.caption,
  }
}

export const image: BlockType = {
  name: 'core/image',
  group: 'media',
  defaults: { alt: '', isDecorative: false },
  order: ['lightbox', 'id', 'width', 'height', 'aspectRatio', 'scale', 'focalPoint', 'sizeSlug', 'linkDestination', 'isDecorative'],
  fields: ['caption'],
  supports: ['align', 'anchor', 'className', 'spacing', 'border', 'shadow'],
  read(block) {
    const found = readPicture(onlyElement(readMarkup(block.parts)))
    if (!found) return null
    return {
      values: { ...readSupports(this.supports, markerValues(block.attributes, MARKUP), found.figure), ...found.values },
      fields: { caption: found.caption },
      children: [],
    }
  },
  readOlder(block) {
    const outer = onlyElement(readMarkup(block.parts))
    // A picture beside a text once had a box around its figure.
    const found = readPicture(outer?.name === 'div' ? onlyElement(outer.nodes) : outer)
    if (!outer || !found) return null
    const marker = markerValues(block.attributes, MARKUP)
    const sizes = Object.fromEntries(['width', 'height'].flatMap((name) => {
      const size = marker[name] ?? found.image.attributes[name]
      return typeof size === 'number' || /^\d+$/.test(String(size ?? '')) ? [[name, `${String(size)}px`]] : []
    }))
    const values = { ...readSupports(this.supports, readSupports(this.supports, marker, found.figure), outer), ...sizes, ...found.values }
    return olderContent(this, block, { values, fields: { caption: found.caption }, children: [] }, (fact) => /^(?:width|height)=\d+$/.test(fact))
  },
  write({ values, fields: { caption } }) {
    const width = cssValue(values.width)
    const height = cssValue(values.height) ?? (width && 'auto')
    const border = writeSupports(['border'], values)
    const ratio = cssValue(values.aspectRatio, '')
    const picture = element('img', writeSupports(['border', 'shadow'], values, {
      src: pictureAddress(values.url),
      alt: values.isDecorative === true ? '' : textIn(values.alt) ?? '',
      class: idClass(values.id),
      style: styleOf({
        'aspect-ratio': ratio,
        'object-fit': cssValue(values.scale),
        // Without a part that is cut off, only the marker has the point.
        'object-position': ratio !== undefined && values.scale === 'cover' ? focalPosition(values.focalPoint) : undefined,
        width,
        height,
      }),
      title: textIn(values.title),
      role: values.isDecorative === true ? 'none' : undefined,
    }))
    const href = linkAddress(values.href)
    const link = { class: textIn(values.linkClass), href, target: textIn(values.linkTarget), rel: textIn(values.rel) }
    const own = {
      class: classesOf(
        'wp-block-image',
        textIn(values.sizeSlug) && `size-${String(values.sizeSlug)}`,
        height !== undefined && 'is-resized',
        (border.class !== undefined || border.style !== undefined) && 'has-custom-border',
      ),
    }
    const inside = (href ? element('a', link, picture) : picture) + (caption ? element('figcaption', { class: 'wp-element-caption' }, caption) : '')
    return { attributes: markerValues(values, MARKUP), parts: [element('figure', outerAttributes(this, values, own, ['border', 'shadow']), inside)] }
  },
}
