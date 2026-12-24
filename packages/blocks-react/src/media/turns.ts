import { closeBlock, openBlock, type Attributes, type Block, type BlockContent, type BlockType } from '@openprim/blocks'
import { audio, cover, file, gallery, image, mediaAddress, mediaText, pictureAddress, playlist, playlistTrack, video } from '@openprim/blocks/media'
import { box, INTO_BOXES } from '../editing/boxes'
import type { EditorBlock } from '../types'
import { largeLine } from './cover'
import { asHtml, endOfAddress, given, type Change } from './files'
import type { MediaBlockTexts } from './texts'

/* What the blocks for media can become. A caption or a block that has no place in the new one stands beside it. */

type Turns = NonNullable<EditorBlock['turnsInto']>
type Turn = Turns[string]

const make = (type: BlockType, values: Change, fields: Readonly<Record<string, string>> = {}, children: readonly Block[] = []): Block => (
  closeBlock(type, { values: given(values), fields, children })
)

/** A turn that reads the block first. */
const from = (type: BlockType, act: (content: BlockContent) => readonly Block[] | null): Turn => (block) => {
  const content = openBlock(type, block)
  return content && act({ ...content, values: { ...type.defaults, ...content.values } })
}

/* The blocks of other groups are written here, so that this group does not load them. */

export const line = (html: string): Block => ({ name: 'core/paragraph', attributes: {}, parts: [`\n<p>${html}</p>\n`], children: [] })
const beside = (caption = ''): readonly Block[] => (caption ? [line(caption)] : [])
const isEmptyLine = ({ name, parts }: Block): boolean => name === 'core/paragraph' && /^\s*<p[^>]*><\/p>\s*$/.test(parts.join(''))

const columns = (...halves: readonly (readonly Block[])[]): Block => box('core/columns', {}, '<div class="wp-block-columns">', '</div>', halves.map((children) => {
  const width = `${100 / halves.length}%`
  return box('core/column', { width }, `<div class="wp-block-column" style="flex-basis:${width}">`, '</div>', children)
}))

const BOXES: Turns = INTO_BOXES

/** The settings that every block has. An alignment only goes along to a block that has it. */
function along({ align, anchor }: Attributes, type: BlockType): Change {
  const hasAlign = typeof align === 'string' && (type.alignments?.some((side) => side === align) ?? true)
  return { align: hasAlign ? align : undefined, anchor }
}

const LINK = ['href', 'rel', 'linkTarget', 'linkClass']
const linkOf = (values: Attributes): Change => (values.href ? { ...Object.fromEntries(LINK.map((name) => [name, values[name]])), linkDestination: values.linkDestination } : {})

const has = (address: Attributes[string] | undefined): boolean => mediaAddress(address) !== undefined
const hasPicture = (address: Attributes[string] | undefined): boolean => pictureAddress(address) !== undefined

export const imageTurns = (words: MediaBlockTexts): Turns => ({
  'core/gallery': (block) => [make(gallery, {}, {}, [block])],
  'core/cover': from(image, ({ values, fields: { caption } }) => (hasPicture(values.url)
    ? [make(cover, { ...along(values, cover), url: values.url, id: values.id, alt: values.alt, dimRatio: 50 }, {}, [largeLine(caption)])]
    : null)),
  'core/file': from(image, ({ values, fields: { caption } }) => (has(values.url) ? [asFile(values.url, values, words, caption)] : null)),
  // The size and the link of the picture stay behind, as in WordPress. The words under it do not.
  'core/media-text': from(image, ({ values, fields: { caption = '' } }) => (hasPicture(values.url)
    ? [make(mediaText, { ...along(values, mediaText), mediaUrl: values.url, mediaId: values.id, mediaAlt: values.alt, mediaType: 'image' }, {}, [line(caption)])]
    : null)),
  ...BOXES,
})

/** Words for a place that is a link itself. */
function withoutLinks(html: string): string {
  // Never part of the page, so nothing in it loads or runs.
  const template = document.createElement('template')
  template.innerHTML = html
  const links = template.content.querySelectorAll('a')
  links.forEach((link) => link.replaceWith(...link.childNodes))
  return links.length > 0 ? template.innerHTML : html
}

/** A block for a file, from one of the others. Its caption is the name. Without one there is only the button, as in WordPress. */
const asFile = (address: Attributes[string] | undefined, values: Attributes, words: MediaBlockTexts, caption = ''): Block => (
  make(file, { ...along(values, file), id: values.id, href: address }, { fileName: withoutLinks(caption), downloadButtonText: asHtml(words.download) })
)

export const galleryTurns: Turns = {
  'core/image': from(gallery, ({ fields: { caption }, children }) => (children.length > 0 ? [...children, ...beside(caption)] : null)),
  ...BOXES,
}

export const audioTurns = (words: MediaBlockTexts): Turns => ({
  'core/playlist': from(audio, ({ values, fields: { caption = '' } }) => (has(values.src)
    ? [make(playlist, along(values, playlist), { caption }, [make(playlistTrack, { id: values.id, src: values.src, title: endOfAddress(String(values.src)) })])]
    : null)),
  'core/file': from(audio, ({ values, fields: { caption } }) => (has(values.src) ? [asFile(values.src, values, words, caption)] : null)),
  ...BOXES,
})

export const videoTurns = (words: MediaBlockTexts): Turns => ({
  'core/cover': from(video, ({ values, fields: { caption } }) => (has(values.src)
    ? [make(cover, { ...along(values, cover), url: values.src, id: values.id, poster: values.poster, backgroundType: 'video', dimRatio: 50 }, {}, [largeLine(caption)])]
    : null)),
  'core/media-text': from(video, ({ values, fields: { caption = '' } }) => (has(values.src)
    ? [make(mediaText, { ...along(values, mediaText), mediaUrl: values.src, mediaId: values.id, mediaType: 'video' }, {}, [line(caption)])]
    : null)),
  'core/file': from(video, ({ values, fields: { caption } }) => (has(values.src) ? [asFile(values.src, values, words, caption)] : null)),
  ...BOXES,
})

/** The picture of a cover, or the film. */
const coverMedia = ({ values }: BlockContent, kind: 'image' | 'video'): Block | null => {
  if (values.backgroundType !== kind || !(kind === 'image' ? hasPicture : has)(values.url)) return null
  return kind === 'image'
    ? make(image, { ...along(values, image), url: values.url, id: values.id, alt: values.alt, sizeSlug: values.sizeSlug, focalPoint: undefined })
    : make(video, { ...along(values, video), src: values.url, id: values.id, poster: values.poster })
}
const apart = (kind: 'image' | 'video'): Turn => from(cover, (content) => {
  const media = coverMedia(content, kind)
  return media && [media, ...content.children.filter((child) => !isEmptyLine(child))]
})

export const coverTurns: Turns = {
  'core/image': apart('image'),
  'core/video': apart('video'),
  'core/media-text': from(cover, ({ values, children }) => ((values.backgroundType === 'image' && hasPicture(values.url)) || (values.backgroundType === 'video' && has(values.url))
    ? [make(mediaText, {
        ...along(values, mediaText), mediaUrl: values.url, mediaId: values.id, mediaAlt: values.alt, mediaType: values.backgroundType, mediaSizeSlug: values.sizeSlug, focalPoint: values.focalPoint,
      }, {}, children.length > 0 ? children : [line('')])]
    : null)),
  ...BOXES,
}

/** The picture or the film of a block with media and text. */
const hasMedia = ({ mediaType, mediaUrl }: Attributes): boolean => (mediaType === 'video' ? has : hasPicture)(mediaUrl)
const mediaOf = ({ values }: BlockContent): Block | null => {
  if (!hasMedia(values)) return null
  return values.mediaType === 'video'
    ? make(video, { src: values.mediaUrl, id: values.mediaId })
    : make(image, { url: values.mediaUrl, id: values.mediaId, alt: values.mediaAlt, sizeSlug: values.mediaSizeSlug, ...linkOf(values) })
}
const split = (type: BlockType): Turn => from(mediaText, (content) => {
  const media = mediaOf(content)
  return media?.name === type.name ? [media, ...content.children.filter((child) => !isEmptyLine(child))] : null
})

export const mediaTextTurns: Turns = {
  'core/image': split(image),
  'core/video': split(video),
  'core/cover': from(mediaText, ({ values, children }) => (hasMedia(values)
    ? [make(cover, {
        ...along(values, cover), url: values.mediaUrl, id: values.mediaId, alt: values.mediaAlt, sizeSlug: values.mediaSizeSlug, focalPoint: values.focalPoint,
        backgroundType: values.mediaType === 'video' ? 'video' : undefined, dimRatio: 50,
      }, {}, children.length > 0 ? children : [largeLine()])]
    : null)),
  'core/group': BOXES['core/group']!,
  'core/details': BOXES['core/details']!,
  'core/columns': from(mediaText, (content) => {
    const media = mediaOf(content)
    if (!media) return null
    return [content.values.mediaPosition === 'right' ? columns(content.children, [media]) : columns([media], content.children)]
  }),
}

export const playlistTurns: Turns = {
  'core/audio': from(playlist, ({ fields: { caption }, children }) => {
    const tracks = children.map(({ attributes: { src, id } }) => (has(src) ? make(audio, { src, id }) : null))
    return tracks.length > 0 && tracks.every((track) => track !== null) ? [...tracks, ...beside(caption)] : null
  }),
  ...BOXES,
}

export const boxTurns = BOXES
