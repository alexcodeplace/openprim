import { childPlaces, closeTag, onlyElement, openTag, readMarkup, toParts } from '../../html/index.js'
import { readSupports } from '../../supports/index.js'
import { boxTag, dress, hasOnlyChildren, olderSettings } from '../../text/settings.js'
import type { Attributes, BlockType } from '../../types.js'
import { isBare } from './marker-block.js'

export interface LoopBlock extends Pick<BlockType, 'name' | 'supports' | 'alignments' | 'defaults'> {
  /** The names of its own attributes, in the order in which WordPress writes them. */
  readonly order: readonly string[]
  readonly className: string
  /** What an older version said, in the attributes of today. `null` when these are the ones of today. */
  readonly older?: (attributes: Attributes) => Attributes | null
  /** Whether it saves no element when nothing is in it. */
  readonly staysBare?: (attributes: Attributes) => boolean
}

/** A block that saves an element around its children, and is completed by the server. `tagName` says which element. */
export function loopBlock({ className, older = () => null, staysBare = () => false, ...facts }: LoopBlock): BlockType {
  const own = { class: className }
  return {
    ...facts,
    group: 'dynamic',
    dynamic: true,
    fields: [],
    children: 'any',
    read(block) {
      const { attributes, children } = block
      if (older(attributes)) return null
      if (isBare(block)) return children.length === 0 && staysBare(attributes) ? { values: attributes, fields: {}, children } : null
      const box = onlyElement(readMarkup(block.parts))
      return box?.name === boxTag(attributes) ? { values: readSupports(facts.supports, attributes, box), fields: {}, children } : null
    },
    readOlder(block) {
      const { children } = block
      const attributes = older(block.attributes) ?? block.attributes
      if (isBare(block)) return { values: attributes, fields: {}, children }
      const box = onlyElement(readMarkup(block.parts))
      if (box?.name !== boxTag(attributes) || !hasOnlyChildren(box.nodes)) return null
      const values = olderSettings(facts, attributes, box, own)
      return values && { values, fields: {}, children }
    },
    write({ values, children }) {
      if (children.length === 0 && staysBare(values)) return { attributes: values, parts: [] }
      const tag = boxTag(values)
      return { attributes: values, parts: toParts(openTag(tag, dress(facts, values, own)), childPlaces(children.length), closeTag(tag)) }
    },
  }
}
