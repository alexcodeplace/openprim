import { element, type TagAttributes } from '../html/index.js'
import { markerValues, readSupports, writeSupports } from '../supports/index.js'
import type { Attributes, Block, BlockContent, BlockType, Json } from '../types.js'
import { areMediaAddresses, figureOf, KEPT, keptBy, mediaAddress, olderContent, outerAttributes, pictureAddress, switchesFrom, textIn, valuesFrom } from './shared.js'

/** What only the markup says. */
const MARKUP = ['autoplay', 'controls', 'loop', 'muted', 'poster', 'preload', 'src', 'playsInline', ...KEPT]
/** The attributes with a setting. */
const KNOWN = ['autoplay', 'controls', 'loop', 'muted', 'poster', 'preload', 'src', 'playsinline']

const isRecord = (value: Json): value is Attributes => typeof value === 'object' && value !== null && !Array.isArray(value)
const tracksOf = ({ tracks }: Attributes): Attributes[] => (Array.isArray(tracks) ? tracks.filter(isRecord) : [])

/** The size and the shadow, which stand on the player and not on the figure. Only what the block has. */
function looksOf(values: Attributes): TagAttributes {
  const { width, height } = values
  const hasWidth = typeof width === 'number'
  const hasHeight = typeof height === 'number'
  const { style } = writeSupports(['shadow'], values, { style: hasWidth && hasHeight ? `aspect-ratio:${width} / ${height}` : undefined })
  return { ...(hasWidth ? { width } : {}), ...(hasHeight ? { height } : {}), ...(style ? { style } : {}) }
}

function contentOf(type: BlockType, block: Block): BlockContent | null {
  const found = figureOf(block)
  const [film, ...others] = found?.inside ?? []
  if (!found || (film && film.name !== 'video') || others.length > 0) return null
  const marker = markerValues(block.attributes, MARKUP)
  if (!areMediaAddresses(...tracksOf(marker).map(({ src }) => src))) return null
  const kept = film ? keptBy(film, [...KNOWN, ...Object.keys(looksOf(marker))], film.nodes.filter((node) => node.kind !== 'element' || node.name !== 'track')) : {}
  if (!kept) return null
  return {
    values: {
      ...readSupports(type.supports, marker, found.figure),
      ...valuesFrom(film, { poster: 'poster', preload: 'preload', src: 'src' }),
      ...switchesFrom(film, { autoplay: 'autoplay', loop: 'loop', muted: 'muted', playsInline: 'playsinline' }),
      ...(film && film.attributes.controls === undefined ? { controls: false } : {}),
      ...kept,
    },
    fields: { caption: found.caption },
    children: [],
  }
}

export const video: BlockType = {
  name: 'core/video',
  group: 'media',
  defaults: { controls: true, preload: 'metadata', tracks: [] },
  order: ['id', 'width', 'height', 'tracks'],
  fields: ['caption'],
  supports: ['align', 'anchor', 'className', 'spacing', 'shadow', 'dimensions'],
  read(block) {
    return contentOf(this, block)
  },
  readOlder(block) {
    const content = contentOf(this, block)
    return content && olderContent(this, block, content, (fact) => fact === 'preload=metadata')
  },
  write({ values, fields: { caption } }) {
    const src = mediaAddress(values.src)
    const tracks = tracksOf(values).map((track) => element('track', {
      src: mediaAddress(track.src),
      label: textIn(track.label),
      srclang: textIn(track.srcLang ?? track.srclang),
      kind: textIn(track.kind),
      default: track.default === true,
    }))
    const film = element('video', {
      ...(values.otherAttributes as TagAttributes | undefined),
      autoplay: values.autoplay === true,
      controls: values.controls === true,
      loop: values.loop === true,
      muted: values.muted === true,
      poster: pictureAddress(values.poster),
      preload: values.preload === 'metadata' ? undefined : textIn(values.preload),
      src,
      playsinline: values.playsInline === true,
      ...looksOf(values),
    }, tracks.join('') + (textIn(values.otherMarkup) ?? ''))
    const inside = (src ? film : '') + (caption ? element('figcaption', { class: 'wp-element-caption' }, caption) : '')
    return {
      attributes: markerValues(values, MARKUP),
      parts: [element('figure', outerAttributes(this, values, { class: 'wp-block-video' }, ['shadow']), inside)],
    }
  },
}
