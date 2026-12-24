import { isBlank, toParts, tokenize } from './html/index.js'
import { sameJson } from './json.js'
import { hasOlderName, isEmptyMarker } from './marker.js'
import type { Attributes, Block } from './types.js'

export interface BlockChange {
  readonly attributes?: Attributes
  readonly parts?: readonly (string | null)[]
  /** Without `parts`, places for more children are added after the last one, and those of missing ones are taken out. */
  readonly children?: readonly Block[]
}

/** Before the end tags that stand last, which is inside the innermost element. */
function innermostPlace(markup: string): number {
  const tokens = tokenize(markup)
  let at = markup.length
  let place = at
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index]!
    if (token.kind !== 'close' && !(token.kind === 'text' && isBlank(token.source))) break
    at -= token.source.length
    if (token.kind === 'close') place = at
  }
  return place
}

function withPlaces(parts: readonly (string | null)[], count: number): readonly (string | null)[] {
  const places = parts.flatMap((part, index) => (part === null ? [index] : []))
  if (places.length === count) return parts
  if (places.length > count) {
    const gone = new Set<number>()
    for (const [order, place] of places.entries()) {
      if (order < count) continue
      gone.add(place)
      const before = parts[place - 1]
      if (order > 0 && typeof before === 'string' && isBlank(before)) gone.add(place - 1)
    }
    return toParts(parts.filter((_, index) => !gone.has(index)))
  }

  const added = Array.from({ length: count - places.length }, () => ['\n\n', null]).flat()
  const last = places.at(-1)
  if (last !== undefined) return toParts(parts.slice(0, last + 1), added, parts.slice(last + 1))
  const markup = parts.join('')
  const place = innermostPlace(markup)
  return toParts(markup.slice(0, place), added.slice(1), markup.slice(place))
}

/** The block with a change. Its markers stay as they were read as long as they still say the same. */
export function changeBlock(block: Block, change: BlockChange): Block {
  const keepsAttributes = change.attributes === undefined || sameJson(change.attributes, block.attributes)
  const attributes = keepsAttributes ? block.attributes : change.attributes!
  const children = change.children ?? block.children
  const parts = change.parts ?? (change.children ? withPlaces(block.parts, children.length) : block.parts)

  const isFilled = children.length > 0 || parts.some((part) => part !== '')
  const wasEmpty = block.open !== undefined && isEmptyMarker(block.open)
  const keepsOpen = block.open !== undefined && keepsAttributes && !(wasEmpty && isFilled)
  // Without its beginning, a block that had no end or an older name is written as a new one.
  const keepsClose = block.close !== undefined && (keepsOpen || (block.close !== '' && !hasOlderName(block.close)))
  return {
    name: block.name,
    attributes,
    parts,
    children,
    ...(keepsOpen && { open: block.open }),
    ...(keepsClose && { close: block.close }),
  }
}
