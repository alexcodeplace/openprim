import { readMarkers } from './marker.js'
import type { Attributes, Block } from './types.js'

interface OpenBlock {
  readonly name: string
  readonly attributes: Attributes
  readonly open: string
  readonly parts: (string | null)[]
  readonly children: Block[]
}

/**
 * Reads a text made of blocks. It never throws, and `writeBlocks` gives the same text back. A block that has no end goes
 * on to the end of the block around it. An end with nothing open is text.
 */
export function readBlocks(content: string): Block[] {
  const blocks: Block[] = []
  const stack: OpenBlock[] = []
  const openNames = new Map<string, number>()

  const addText = (text: string) => {
    if (text === '') return
    const parent = stack.at(-1)
    if (parent) parent.parts.push(text)
    else blocks.push({ name: null, attributes: {}, parts: [text], children: [] })
  }
  const addBlock = (block: Block) => {
    const parent = stack.at(-1)
    parent?.parts.push(null)
    ;(parent?.children ?? blocks).push(block)
  }
  const closeLast = (close: string) => {
    const block = stack.pop()!
    openNames.set(block.name, openNames.get(block.name)! - 1)
    addBlock({ ...block, close })
  }

  let done = 0
  for (const { start, end, kind, name, attributes } of readMarkers(content)) {
    if (kind === 'close' && stack.length === 0) continue
    addText(content.slice(done, start))
    done = end
    const source = content.slice(start, end)
    if (kind === 'close') {
      // An end with a name that is not open ends the last block, as in WordPress.
      if (openNames.get(name)) while (stack.at(-1)!.name !== name) closeLast('')
      closeLast(source)
    } else if (kind === 'empty') {
      addBlock({ name, attributes, parts: [], children: [], open: source, close: '' })
    } else {
      stack.push({ name, attributes, open: source, parts: [], children: [] })
      openNames.set(name, (openNames.get(name) ?? 0) + 1)
    }
  }
  addText(content.slice(done))
  while (stack.length > 0) closeLast('')
  return blocks
}
