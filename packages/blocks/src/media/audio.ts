import { element, type TagAttributes } from '../html/index.js'
import { markerValues, readSupports } from '../supports/index.js'
import type { Block, BlockContent, BlockType } from '../types.js'
import { figureOf, KEPT, keptBy, mediaAddress, olderContent, outerAttributes, switchesFrom, textIn, valuesFrom } from './shared.js'

/** What only the markup says. */
const MARKUP = ['src', 'autoplay', 'loop', 'preload', ...KEPT]
/** The attributes with a setting, and the one that every player has. */
const KNOWN = ['src', 'autoplay', 'loop', 'preload', 'controls']

function contentOf(type: BlockType, block: Block): BlockContent | null {
  const marker = markerValues(block.attributes, MARKUP)
  // Without a sound there is no markup either.
  if (block.parts.join('').trim() === '') return { values: marker, fields: { caption: '' }, children: [] }
  const found = figureOf(block)
  const [sound, ...others] = found?.inside ?? []
  if (!found || sound?.name !== 'audio' || others.length > 0) return null
  const kept = keptBy(sound, KNOWN)
  if (!kept) return null
  return {
    values: {
      ...readSupports(type.supports, marker, found.figure),
      ...valuesFrom(sound, { src: 'src', preload: 'preload' }),
      ...switchesFrom(sound, { autoplay: 'autoplay', loop: 'loop' }),
      ...kept,
    },
    fields: { caption: found.caption },
    children: [],
  }
}

export const audio: BlockType = {
  name: 'core/audio',
  group: 'media',
  defaults: {},
  order: ['id'],
  fields: ['caption'],
  supports: ['align', 'anchor', 'className', 'spacing'],
  read(block) {
    return contentOf(this, block)
  },
  readOlder(block) {
    const content = contentOf(this, block)
    // An empty one once had a player all the same.
    const isEmpty = content?.values.src === undefined
    return content && olderContent(this, block, content, (fact) => isEmpty && (fact === 'controls' || fact === 'class wp-block-audio'))
  },
  write({ values, fields: { caption } }) {
    const attributes = markerValues(values, MARKUP)
    const src = mediaAddress(values.src)
    if (!src) return { attributes, parts: [] }
    const sound = element('audio', {
      ...(values.otherAttributes as TagAttributes | undefined),
      controls: true,
      src,
      autoplay: values.autoplay === true,
      loop: values.loop === true,
      preload: textIn(values.preload),
    }, textIn(values.otherMarkup))
    const inside = sound + (caption ? element('figcaption', { class: 'wp-element-caption' }, caption) : '')
    return { attributes, parts: [element('figure', outerAttributes(this, values, { class: 'wp-block-audio' }), inside)] }
  },
}
