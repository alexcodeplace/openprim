import { childPlaces, closeTag, element, onlyElement, onlyElements, openTag, readClasses, readMarkup, toParts, type HtmlElement } from '../html/index.js'
import { markerValues, presetName, readSupports } from '../supports/index.js'
import { hasOnlyChildren } from '../text/settings.js'
import type { Attributes, Block, BlockContent, BlockType } from '../types.js'
import { areMediaAddresses, classesOf, focalPosition, idClass, linkAddress, mediaAddress, olderContent, outerAttributes, pictureAddress, styleOf, textIn, valuesFrom } from './shared.js'

/** What only the markup says. */
const MARKUP = ['mediaAlt', 'mediaUrl', 'linkTarget', 'href', 'rel', 'linkClass']

const HALF = 50

function contentOf(type: BlockType, block: Block): { readonly box: HtmlElement; readonly content: BlockContent } | null {
  const box = onlyElement(readMarkup(block.parts))
  const inside = box?.name === 'div' ? onlyElements(box.nodes) : null
  const figure = inside?.find(({ name }) => name === 'figure')
  const texts = inside?.find(({ name }) => name === 'div')
  if (!box || inside?.length !== 2 || !figure || !texts || !hasOnlyChildren(texts.nodes)) return null
  const shown = onlyElements(figure.nodes)
  if (!shown || shown.length > 1) return null
  const link = shown[0]?.name === 'a' ? shown[0] : null
  const media = link ? onlyElement(link.nodes) : shown[0]
  if (media && media.name !== 'img' && media.name !== 'video') return null

  const marker = markerValues(block.attributes, MARKUP)
  // It becomes the address of the link when somebody chooses the page of the file.
  if (!areMediaAddresses(marker.mediaLink)) return null
  return {
    box,
    content: {
      values: {
        ...readSupports(type.supports, marker, box),
        ...valuesFrom(media, { mediaUrl: 'src', mediaAlt: 'alt' }),
        ...valuesFrom(link, { href: 'href', rel: 'rel', linkTarget: 'target', linkClass: 'class' }),
      },
      fields: {},
      children: block.children,
    },
  }
}

function mediaOf(values: Attributes): string {
  const isFilm = values.mediaType === 'video'
  const src = isFilm ? mediaAddress(values.mediaUrl) : pictureAddress(values.mediaUrl)
  if (!src) return ''
  if (isFilm) return element('video', { controls: true, src })
  const id = idClass(values.mediaId)
  const picture = element('img', {
    src,
    alt: textIn(values.mediaAlt) ?? '',
    class: classesOf(id, id && `size-${textIn(values.mediaSizeSlug) ?? 'full'}`),
    style: styleOf({ 'object-position': values.imageFill === true ? focalPosition(values.focalPoint) ?? '50% 50%' : undefined }),
  })
  const href = linkAddress(values.href)
  return href ? element('a', { class: textIn(values.linkClass), href, target: textIn(values.linkTarget), rel: textIn(values.rel) }, picture) : picture
}

export const mediaText: BlockType = {
  name: 'core/media-text',
  group: 'media',
  defaults: { align: 'none', mediaAlt: '', mediaPosition: 'left', mediaWidth: HALF, isStackedOnMobile: true, useFeaturedImage: false },
  order: [
    'align', 'mediaPosition', 'mediaId', 'mediaLink', 'linkDestination', 'mediaType', 'mediaWidth', 'mediaSizeSlug', 'isStackedOnMobile',
    'verticalAlignment', 'imageFill', 'focalPoint', 'useFeaturedImage',
  ],
  fields: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['wide', 'full'],
  children: 'any',
  read(block) {
    return contentOf(this, block)?.content ?? null
  },
  readOlder(block) {
    const found = contentOf(this, block)
    if (!found) return null
    const { box, content } = found
    const values: Attributes = {
      ...content.values,
      // Stacking was once the exception.
      ...(block.attributes.isStackedOnMobile === undefined ? { isStackedOnMobile: readClasses(box.attributes.class).includes('is-stacked-on-mobile') } : {}),
    }
    const url = textIn(values.mediaUrl) ?? ''
    // A picture that fills its half was once the background of the figure.
    const known = new Set(['class is-image-fill', ...[url, `"${url}"`, `'${url}'`].map((address) => `style background-image:url(${address})`)])
    const position = `style background-position:${focalPosition(values.focalPoint) ?? '50% 50%'}`
    return olderContent(this, block, { ...content, values }, (fact) => known.has(fact) || fact === position)
  },
  write({ values, children }) {
    const width = typeof values.mediaWidth === 'number' ? values.mediaWidth : HALF
    const isRight = values.mediaPosition === 'right'
    const beside = presetName(values.verticalAlignment)
    const own = {
      class: classesOf(
        'wp-block-media-text',
        isRight && 'has-media-on-the-right',
        values.isStackedOnMobile !== false && 'is-stacked-on-mobile',
        beside && `is-vertically-aligned-${beside}`,
        values.imageFill === true && 'is-image-fill-element',
      ),
      style: styleOf({ 'grid-template-columns': width === HALF ? undefined : isRight ? `auto ${width}%` : `${width}% auto` }),
    }
    const figure = element('figure', { class: 'wp-block-media-text__media' }, mediaOf(values))
    return {
      attributes: markerValues(values, MARKUP),
      parts: toParts(
        openTag('div', outerAttributes(this, values, own)) + (isRight ? '' : figure) + openTag('div', { class: 'wp-block-media-text__content' }),
        childPlaces(children.length),
        closeTag('div') + (isRight ? figure : '') + closeTag('div'),
      ),
    }
  },
}
