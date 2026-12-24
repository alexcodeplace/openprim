import { childPlaces, isBlank } from '../../html/index.js'
import { markerValues } from '../../supports/index.js'
import { isButtonAddress } from '../../table/address.js'
import type { Attributes, Block, BlockContent, BlockType, Json } from '../../types.js'

interface Marker extends Pick<BlockType, 'name' | 'defaults' | 'supports' | 'children' | 'parents' | 'alignments' | 'sizes'> {
  readonly fields?: readonly string[]
  readonly order: readonly string[]
  /** The attributes that lead somewhere. With a script in one of them, the block stays closed. */
  readonly addresses?: readonly string[]
  /** What an older version said, in the attributes of today. `null` when these are the ones of today. */
  readonly older?: (attributes: Attributes) => Attributes | null
}

const mayLead = (address: Json | undefined): boolean => typeof address !== 'string' || address === '' || isButtonAddress(address)

/**
 * A block without markup of its own: its marker says everything, and the app makes the markup when the page is shown.
 * The marker has its fields, too. An empty one stays with the values, so that it is still there when nothing changed.
 */
export function markerType({ fields = [], addresses = [], older = () => null, ...type }: Marker): BlockType {
  function contentOf(attributes: Attributes, { parts, children }: Block): BlockContent | null {
    if (!isBlank(parts.join('')) || (!type.children && children.length > 0) || !addresses.every((name) => mayLead(attributes[name]))) return null
    const texts = fields.flatMap((name): [string, string][] => {
      const text = attributes[name]
      return typeof text === 'string' && text !== '' ? [[name, text]] : []
    })
    const filled = texts.map(([name]) => name)
    return {
      values: markerValues(attributes, filled),
      fields: { ...Object.fromEntries(fields.map((name) => [name, ''])), ...Object.fromEntries(texts) },
      children,
    }
  }

  return {
    ...type,
    group: 'dynamic',
    dynamic: true,
    fields,
    read: (block) => (older(block.attributes) ? null : contentOf(block.attributes, block)),
    readOlder(block) {
      const attributes = older(block.attributes)
      return attributes && contentOf(attributes, block)
    },
    write({ values, fields: texts, children }) {
      const filled = Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== ''))
      const others = markerValues(values, [...Object.keys(filled), ...addresses.filter((name) => !mayLead(values[name]))])
      return { attributes: { ...filled, ...others }, parts: childPlaces(children.length) }
    },
  }
}
