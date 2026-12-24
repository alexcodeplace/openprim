import { decodeAttribute } from '../../html/escape.js'
import { childPlaces, escapeAttribute, isBlank } from '../../html/index.js'
import { markerValues, valueAt } from '../../supports/index.js'
import type { Attributes, Block, BlockContent, BlockType, Json } from '../../types.js'

/** What is special about a block that saves nothing but its marker, and the children in it when it has some. */
export interface MarkerBlock extends Pick<BlockType, 'name' | 'supports' | 'alignments' | 'children' | 'parents' | 'ancestors'> {
  /** The names of its own attributes, in the order in which WordPress writes them. */
  readonly order: readonly string[]
  readonly defaults?: Attributes
  /** The attributes that people write as a text: only words, or inline HTML. */
  readonly texts?: { readonly [name: string]: 'words' | 'html' }
  /** What an older version said, in the attributes of today. `null` when these are the ones of today. */
  readonly older?: (attributes: Attributes) => Attributes | null
}

/** Whether there is nothing in it but its children. */
export const isBare = ({ parts }: Block): boolean => parts.every((part) => part === null || isBlank(part))

export const isRecord = (value: Json | undefined): value is Attributes => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Older versions have the alignment of the text in an attribute of its own. */
function withoutTextAlign(attributes: Attributes): Attributes | null {
  const { textAlign, ...others } = attributes
  if (typeof textAlign !== 'string' || textAlign === '') return null
  const typography = valueAt(others, 'style', 'typography')
  return {
    ...others,
    style: { ...(isRecord(others.style) && others.style), typography: { textAlign, ...(isRecord(typography) && typography) } },
  }
}

const isFilled = (value: Json | undefined): value is string => typeof value === 'string' && value !== ''

export function markerBlock({ defaults = {}, texts = {}, older, ...facts }: MarkerBlock): BlockType {
  const names = Object.keys(texts)

  /** An empty text stays among the values, because many contents write it down. */
  function contentOf(attributes: Attributes, children: readonly Block[]): BlockContent {
    const fields = names.map((name): [string, string] => {
      const text = attributes[name]
      return [name, !isFilled(text) ? '' : texts[name] === 'words' ? escapeAttribute(text) : text]
    })
    return { values: markerValues(attributes, names.filter((name) => isFilled(attributes[name]))), fields: Object.fromEntries(fields), children }
  }

  function fromOlder(attributes: Attributes): Attributes | null {
    const aligned = facts.supports.includes('textAlign') ? withoutTextAlign(attributes) : null
    return older?.(aligned ?? attributes) ?? aligned
  }

  const isOurs = (block: Block): boolean => isBare(block) && (facts.children !== undefined || block.children.length === 0)

  return {
    ...facts,
    group: 'dynamic',
    dynamic: true,
    defaults,
    fields: names,
    read: (block) => (isOurs(block) && !fromOlder(block.attributes) ? contentOf(block.attributes, block.children) : null),
    readOlder(block) {
      const attributes = isOurs(block) ? fromOlder(block.attributes) : null
      return attributes && contentOf(attributes, block.children)
    },
    write({ values, fields, children }) {
      const filled = names.flatMap((name): [string, string][] => {
        const text = fields[name]
        return text ? [[name, texts[name] === 'words' ? decodeAttribute(text) : text]] : []
      })
      return { attributes: { ...values, ...Object.fromEntries(filled) }, parts: childPlaces(children.length) }
    },
  }
}
