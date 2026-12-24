import { childPlaces, closeTag, element, onlyElement, openTag, readMarkup, toParts } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import { hasOnlyChildren, isGap } from '../text/settings.js'
import type { Block, BlockContent, BlockType } from '../types.js'
import { classesOf, olderContent, outerAttributes, textIn } from './shared.js'

const LIST = 'wp-block-playlist__tracklist'

function contentOf(type: BlockType, block: Block): BlockContent | null {
  // The marker has the caption, too. One that stands only there was never cleaned as HTML, so that block stays closed.
  const marker = markerValues(block.attributes, ['caption'])
  const isOnlyInMarker = textIn(block.attributes.caption) !== undefined
  if (block.parts.join('').trim() === '') return isOnlyInMarker ? null : { values: marker, fields: { caption: '' }, children: [] }
  const figure = onlyElement(readMarkup(block.parts))
  const [list, caption, ...others] = figure?.name === 'figure' ? figure.nodes.filter((node) => !isGap(node)) : []
  if (!figure || list?.kind !== 'element' || list.name !== 'ol' || !hasOnlyChildren(list.nodes) || others.length > 0) return null
  if (caption ? caption.kind !== 'element' || caption.name !== 'figcaption' || caption.inner === null : isOnlyInMarker) return null
  return {
    values: readSupports(type.supports, marker, figure),
    fields: { caption: caption?.kind === 'element' ? caption.inner ?? '' : '' },
    children: block.children,
  }
}

export const playlist: BlockType = {
  name: 'core/playlist',
  group: 'media',
  defaults: {
    type: 'audio', order: 'asc', showTracklist: true, showImages: true, showPlayButtonArtwork: false, showArtists: true, showNumbers: true,
    showTrackLength: true, waveformStyle: 'bars', caption: '',
  },
  order: [
    'type', 'order', 'showTracklist', 'showImages', 'showPlayButtonArtwork', 'showArtists', 'showNumbers', 'showTrackLength',
    'waveformStyle', 'waveformColor', 'waveformGradient', 'waveformBackgroundColor', 'waveformBackgroundGradient', 'caption',
  ],
  fields: ['caption'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  children: ['core/playlist-track'],
  read(block) {
    return contentOf(this, block)
  },
  readOlder(block) {
    const content = contentOf(this, block)
    return content && olderContent(this, block, content)
  },
  write({ values, fields: { caption = '' }, children }) {
    const shown = classesOf(
      LIST,
      values.showTracklist === false && `${LIST}-is-hidden`,
      values.showArtists === false && `${LIST}-artist-is-hidden`,
      values.showTrackLength === false && `${LIST}-length-is-hidden`,
      values.showNumbers !== false && `${LIST}-show-numbers`,
    )
    return {
      attributes: { ...values, caption },
      parts: toParts(
        openTag('figure', outerAttributes(this, values, { class: 'wp-block-playlist' })) + openTag('ol', { class: shown }),
        childPlaces(children.length),
        closeTag('ol') + (caption ? element('figcaption', { class: 'wp-element-caption' }, caption) : '') + closeTag('figure'),
      ),
    }
  },
}
