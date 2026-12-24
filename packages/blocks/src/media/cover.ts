import { childPlaces, closeTag, element, onlyElement, openTag, readClasses, readMarkup, toParts, type HtmlElement } from '../html/index.js'
import { cssValue, gradientName, markerValues, presetName, readSupports } from '../supports/index.js'
import { boxTag, hasOnlyChildren, isGap } from '../text/settings.js'
import type { Attributes, Block, BlockType } from '../types.js'
import {
  areMediaAddresses, classesOf, focalPosition, idClass, isPictureAddress, mediaAddress, olderContent, outerAttributes, pictureAddress, styleOf, textIn, valuesFrom,
} from './shared.js'

/** What only the markup says. */
const MARKUP = ['poster']

/** A film from another site. The content has only its address, and the server makes a player of it. */
const FOREIGN = 'embed-video'

/** An address in `url()`. The signs that would end it stand in another form. */
const cssAddress = (address: string): string => `url(${address.replace(/[\t\n\f\r "'()\\]/g, (sign) => `%${sign.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`)})`

function backgroundOf(values: Attributes): string {
  const src = values.backgroundType === 'image' ? pictureAddress(values.url) : mediaAddress(values.url)
  if (!src) return ''
  if (values.backgroundType === FOREIGN) {
    const address = src.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const wrapper = element('div', { class: 'wp-block-embed__wrapper' }, address)
    return element('figure', { class: 'wp-block-cover__video-background wp-block-cover__embed-background wp-block-embed' }, wrapper)
  }
  const position = focalPosition(values.focalPoint)
  const fit = { style: styleOf({ 'object-position': position }), 'data-object-fit': 'cover', 'data-object-position': position }
  if (values.backgroundType === 'video') {
    return element('video', {
      class: 'wp-block-cover__video-background intrinsic-ignore', autoplay: true, muted: true, loop: true, playsinline: true, src, poster: pictureAddress(values.poster), ...fit,
    })
  }
  if (values.backgroundType !== 'image') return ''
  const alt = textIn(values.alt)
  const size = textIn(values.sizeSlug)
  const [isFixed, isRepeated] = [values.hasParallax === true, values.isRepeated === true]
  const picture = classesOf('wp-block-cover__image-background', idClass(values.id), size && `size-${size}`, isFixed && 'has-parallax', isRepeated && 'is-repeated')
  if (!isFixed && !isRepeated) return element('img', { class: picture, alt: alt ?? '', src, ...fit })
  return element('div', {
    role: alt && 'img',
    'aria-label': alt,
    class: picture,
    style: styleOf({ 'background-position': position ?? '50% 50%', 'background-image': cssAddress(src) }),
  })
}

function overlayOf(values: Attributes, hasBackground: boolean): string {
  const [color, gradient] = [presetName(values.overlayColor), gradientName(values.gradient)]
  const ownGradient = cssValue(values.customGradient)
  const hasGradient = Boolean(gradient || ownGradient)
  const dim = typeof values.dimRatio === 'number' ? Math.round(values.dimRatio / 10) * 10 : 100
  return element('span', {
    'aria-hidden': 'true',
    class: classesOf(
      'wp-block-cover__background',
      color && `has-${color}-background-color`,
      dim !== 50 && `has-background-dim-${dim}`,
      'has-background-dim',
      hasGradient && hasBackground && 'wp-block-cover__gradient-background',
      hasGradient && 'has-background-gradient',
      gradient && `has-${gradient}-gradient-background`,
    ),
    style: styleOf({ 'background-color': color ? undefined : cssValue(values.customOverlayColor), background: ownGradient }),
  })
}

function outerOf(type: BlockType, values: Attributes) {
  const { minHeight, minHeightUnit, contentPosition } = values
  const place = presetName(contentPosition)
  // The gradient belongs to the layer over the picture.
  return outerAttributes(type, markerValues(values, ['gradient']), {
    class: classesOf(
      'wp-block-cover',
      values.isDark === false && 'is-light',
      values.hasParallax === true && 'has-parallax',
      values.isRepeated === true && 'is-repeated',
      place && place !== 'center' && place !== 'center-center' && `has-custom-content-position is-position-${place}`,
    ),
    style: styleOf({ 'min-height': cssValue(typeof minHeight === 'number' && textIn(minHeightUnit) ? `${minHeight}${String(minHeightUnit)}` : minHeight) }),
  })
}

/** How dark an older cover is. It says so in a class, sometimes on its outer element, and half dark when no number stands there. */
function dimOf(elements: readonly HtmlElement[]): number {
  const names = elements.flatMap(({ attributes }) => readClasses(attributes.class))
  const step = names.flatMap((name) => /^has-background-dim-(\d+)$/.exec(name)?.[1] ?? [])[0]
  return step !== undefined ? Number(step) : names.includes('has-background-dim') ? 50 : 0
}

function outerElement(block: Block): HtmlElement | null {
  const outer = onlyElement(readMarkup(block.parts))
  const { url, backgroundType = 'image' } = block.attributes
  return outer && outer.name === boxTag({ tagName: outer.name }) && (backgroundType === 'image' ? isPictureAddress(url) : areMediaAddresses(url)) ? outer : null
}

const filmIn = ({ nodes }: HtmlElement): HtmlElement | undefined => nodes.find((node): node is HtmlElement => node.kind === 'element' && node.name === 'video')

export const cover: BlockType = {
  name: 'core/cover',
  group: 'media',
  defaults: {
    alt: '', useFeaturedImage: false, hasParallax: false, isRepeated: false, dimRatio: 100, backgroundType: 'image', isDark: true, tagName: 'div',
    allowedVideoProviders: ['youtube', 'vimeo', 'videopress', 'animoto', 'tiktok', 'wordpress-tv'],
  },
  order: [
    'url', 'useFeaturedImage', 'id', 'alt', 'hasParallax', 'isRepeated', 'dimRatio', 'overlayColor', 'customOverlayColor',
    'isUserOverlayColor', 'backgroundType', 'focalPoint', 'minHeight', 'minHeightUnit', 'gradient', 'customGradient', 'contentPosition',
    'isDark', 'templateLock', 'tagName', 'sizeSlug', 'allowedVideoProviders',
  ],
  fields: [],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  sizes: ['minWidth', 'aspectRatio'],
  colors: ['text', 'link'],
  children: 'any',
  read(block) {
    const outer = outerElement(block)
    if (!outer) return null
    const marker = readSupports(this.supports, markerValues(block.attributes, MARKUP), outer)
    return { values: { ...marker, ...valuesFrom(filmIn(outer), { poster: 'poster' }) }, fields: {}, children: block.children }
  },
  readOlder(block) {
    const outer = outerElement(block)
    const inside = outer?.nodes.filter((node) => !isGap(node)) ?? []
    const holder = inside.at(-1)
    // The background once stood in the style of the outer element, or behind the overlay.
    if (!outer || holder?.kind !== 'element' || !hasOnlyChildren(holder.nodes)) return null
    const around = inside.slice(0, -1).filter((node) => node.kind === 'element')
    if (around.length !== inside.length - 1 || around.some(({ nodes }) => nodes.length > 0)) return null

    const values: Attributes = {
      ...readSupports(this.supports, markerValues(block.attributes, MARKUP), outer),
      ...valuesFrom(filmIn(outer), { poster: 'poster' }),
      ...(block.attributes.dimRatio === undefined ? { dimRatio: dimOf([outer, ...around]) } : {}),
    }
    const url = textIn(values.url) ?? ''
    const known = new Set([
      'class has-background-dim',
      ...[url, `"${url}"`, `'${url}'`].map((address) => `style background-image:url(${address})`),
      'style background-position:50% 50%',
      'role=img',
    ])
    return olderContent(this, block, { values, fields: {}, children: block.children }, (fact) => known.has(fact))
  },
  write({ values, children }) {
    const tag = boxTag(values)
    const background = backgroundOf(values)
    return {
      attributes: markerValues(values, MARKUP),
      parts: toParts(
        openTag(tag, outerOf(this, values)) + background + overlayOf(values, background !== '') + openTag('div', { class: 'wp-block-cover__inner-container' }),
        childPlaces(children.length),
        closeTag('div') + closeTag(tag),
      ),
    }
  },
}
