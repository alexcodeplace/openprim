import { childPlaces, closeTag, element, onlyElement, openTag, readClasses, readMarkup, toParts, type HtmlElement, type HtmlNode } from '../html/index.js'
import { closeBlock } from '../open.js'
import { markerValues, readSupports, valueAt } from '../supports/index.js'
import { hasOnlyChildren, isGap } from '../text/settings.js'
import type { Attributes, Block, BlockType } from '../types.js'
import { image, readPicture } from './image.js'
import { classesOf, olderContent, outerAttributes } from './shared.js'

interface Gallery {
  readonly figure: HtmlElement
  readonly inside: readonly HtmlNode[]
  readonly caption: string
}

function partsOf(block: Block): Gallery | null {
  const figure = onlyElement(readMarkup(block.parts))
  if (!figure || (figure.name !== 'figure' && figure.name !== 'ul')) return null
  const inside = figure.nodes.filter((node) => !isGap(node))
  const last = inside.at(-1)
  if (last?.kind !== 'element' || last.name !== 'figcaption') return { figure, inside, caption: '' }
  return last.inner === null ? null : { figure, inside: inside.slice(0, -1), caption: last.inner }
}

/** Where the pictures of an older gallery lead, in the words of today. */
const LINKS: ReadonlyMap<string, string> = new Map([['file', 'media'], ['media', 'media'], ['post', 'attachment'], ['attachment', 'attachment']])

function imageFrom(item: HtmlNode, { linkTo, sizeSlug }: Attributes): Block | null {
  const found = item.kind === 'element' && item.name === 'li' ? readPicture(onlyElement(item.nodes)) : null
  if (!found) return null
  const { attributes } = found.image
  const id = attributes['data-id'] ?? /(?:^|\s)wp-image-(\d+)(?:\s|$)/.exec(attributes.class ?? '')?.[1]
  const values = {
    ...(id !== undefined && /^\d+$/.test(id) ? { id: Number(id) } : {}),
    sizeSlug: typeof sizeSlug === 'string' ? sizeSlug : 'large',
    linkDestination: (typeof linkTo === 'string' ? LINKS.get(linkTo) : undefined) ?? 'none',
    ...found.values,
  }
  return closeBlock(image, { values, fields: { caption: found.caption }, children: [] })
}

/** An older gallery has its pictures in a list, and no blocks. */
function imagesOf(inside: readonly HtmlNode[], attributes: Attributes): Block[] | null {
  const [list, ...others] = inside
  const items = list?.kind === 'element' && list.name === 'ul' && others.length === 0 ? list.nodes.filter((node) => !isGap(node)) : inside
  const images = items.map((item) => imageFrom(item, attributes))
  return images.length > 0 && images.every((one) => one !== null) ? images : null
}

export const gallery: BlockType = {
  name: 'core/gallery',
  group: 'media',
  defaults: {
    images: [], ids: [], navigationButtonType: 'icon', shortCodeTransforms: [], imageCrop: true, randomOrder: false,
    fixedHeight: true, sizeSlug: 'large', allowResize: false, aspectRatio: 'auto',
  },
  order: [
    'ids', 'dynamicContent', 'navigationButtonType', 'shortCodeTransforms', 'columns', 'imageCrop', 'randomOrder', 'fixedHeight',
    'linkTarget', 'linkTo', 'sizeSlug', 'allowResize', 'aspectRatio',
  ],
  fields: ['caption'],
  supports: ['align', 'anchor', 'className', 'color', 'spacing', 'border', 'shadow', 'dimensions', 'layout'],
  colors: ['background', 'gradient'],
  children: ['core/image'],
  read(block) {
    const found = partsOf(block)
    if (found?.figure.name !== 'figure' || !hasOnlyChildren(found.inside)) return null
    return { values: readSupports(this.supports, block.attributes, found.figure), fields: { caption: found.caption }, children: block.children }
  },
  readOlder(block) {
    const found = partsOf(block)
    if (!found) return null
    const marker = markerValues(block.attributes, ['images', 'ids'])
    const values = readSupports(this.supports, marker, found.figure)
    const fields = { caption: found.caption }
    if (found.figure.name === 'figure' && hasOnlyChildren(found.inside)) return olderContent(this, block, { values, fields, children: block.children })

    const children = imagesOf(found.inside, marker)
    if (!children) return null
    const { linkTo, columns } = marker
    const counted = readClasses(found.figure.attributes.class).flatMap((name) => /^columns-(\d+)$/.exec(name)?.[1] ?? [])[0]
    const today = {
      ...values,
      ...(typeof linkTo === 'string' ? { linkTo: LINKS.get(linkTo) ?? linkTo } : {}),
      ...(columns === undefined && counted !== undefined ? { columns: Number(counted) } : {}),
    }
    return olderContent(this, block, { values: today, fields, children }, (fact) => /^data-(?:id|link|full-url)=|^class blocks-gallery-(?:grid|item(?:__caption)?)$/.test(fact))
  },
  write({ values, fields: { caption }, children }) {
    const isGrid = valueAt(values, 'layout', 'type') === 'grid'
    const own = {
      class: classesOf(
        'wp-block-gallery has-nested-images',
        !isGrid && `columns-${typeof values.columns === 'number' ? values.columns : 'default'}`,
        !isGrid && values.imageCrop !== false && 'is-cropped',
      ),
    }
    return {
      attributes: values,
      parts: toParts(
        openTag('figure', outerAttributes(this, values, own)),
        childPlaces(children.length),
        (caption ? element('figcaption', { class: 'blocks-gallery-caption wp-element-caption' }, caption) : '') + closeTag('figure'),
      ),
    }
  },
}
