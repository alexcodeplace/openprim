import { closedName, closeMarker, isEmptyMarker, openMarker } from './marker.js'
import type { Block } from './types.js'

function isEmpty(block: Block): boolean {
  return !block.close && block.children.length === 0 && block.parts.every((part) => !part)
}

/**
 * Writes blocks as text. What was read comes back as the same characters. It adds nothing between blocks: the empty line
 * that usually stands there is a block with `name: null`.
 */
export function writeBlocks(blocks: readonly Block[]): string {
  const written: string[] = []
  // Blocks without an end, after which nothing has come yet. When something comes, they need one.
  let unclosed: string[] = []
  const write = (text: string) => {
    if (text === '') return
    for (const name of unclosed) written.push(closeMarker(name))
    unclosed = []
    written.push(text)
  }

  const openNames = new Map<string, number>()
  const count = (name: string, by: number) => openNames.set(name, (openNames.get(name) ?? 0) + by)

  const root: Block = { name: null, attributes: {}, parts: [], children: blocks }
  const stack = [{ block: root, part: 0, child: 0 }]
  const enter = (block: Block | undefined) => {
    if (!block) return
    if (block.name !== null) {
      write(block.open ?? openMarker(block.name, block.attributes, isEmpty(block)))
      count(block.name, 1)
    }
    stack.push({ block, part: 0, child: 0 })
  }
  const leave = (block: Block) => {
    if (block.name === null) return
    count(block.name, -1)
    if (block.open === undefined ? isEmpty(block) : isEmptyMarker(block.open)) return
    let close = block.close ?? closeMarker(block.name)
    if (close === '' && block.open !== undefined) {
      unclosed.push(block.name)
      return
    }
    // An end with another name was read where that name was not open. Elsewhere it would end the wrong block.
    const said = closedName(close)
    if (close === '' || (said !== block.name && (unclosed.length > 0 || openNames.get(said)))) close = closeMarker(block.name)
    // The end of this block ends those in it, too, unless they have the same name.
    if (!unclosed.includes(block.name)) unclosed = []
    write(close)
  }

  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const { block } = frame
    if (frame.part < block.parts.length) {
      const part = block.parts[frame.part++] ?? null
      if (part === null) enter(block.children[frame.child++])
      else write(part)
    } else if (frame.child < block.children.length) {
      enter(block.children[frame.child++])
    } else {
      stack.pop()
      leave(block)
    }
  }
  return written.join('')
}
