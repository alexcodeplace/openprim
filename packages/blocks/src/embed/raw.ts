import { markerValues } from '../supports/index.js'
import type { Block, BlockContent, BlockType } from '../types.js'
import { writeBlocks } from '../write.js'

/**
 * A block that is nothing but a text between its markers, kept in `value`. The text is never read as HTML, so that a
 * broken one opens, too. The line breaks next to the markers do not belong to it. Markers in it are a part of the text.
 * A text that stands only in the marker is never cleaned and WordPress does not show it, so that block stays closed.
 */
export function rawText(name: string, value: string): BlockType {
  const read = (block: Block): BlockContent | null => {
    const text = writeBlocks([{ name: null, attributes: {}, parts: block.parts, children: block.children }]).replace(/^\r?\n/, '').replace(/\r?\n$/, '')
    if (!text && block.attributes[value] !== undefined) return null
    return { values: text ? { ...block.attributes, [value]: text } : block.attributes, fields: {}, children: [] }
  }
  return {
    name,
    group: 'embed',
    defaults: {},
    fields: [],
    supports: [],
    read,
    // Without the line breaks, or with blocks in it.
    readOlder: read,
    write({ values }) {
      const text = values[value]
      return { attributes: markerValues(values, [value]), parts: typeof text === 'string' && text !== '' ? [`\n${text}\n`] : [] }
    },
  }
}
