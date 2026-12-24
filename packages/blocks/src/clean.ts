import { changeBlock } from './change.js'
import { isBlank, tokenize, toParts, type HtmlToken } from './html/index.js'
import { beginsMarker } from './marker.js'
import { readBlocks } from './read.js'
import type { Block } from './types.js'
import { writeBlocks } from './write.js'

type Clean = (html: string) => string

/** The words that stand for a child while the markup around it is cleaned. The content does not have them. */
function unusedWord(content: string): string {
  const used = new Set(Array.from(content.matchAll(/blockplace(\d{1,9})x/g), ([, number]) => Number(number)))
  let number = 0
  while (used.has(number)) number++
  return `blockplace${number}x`
}

/**
 * The source of a tag, comment or script without a marker in it. The app's function may have written "&lt;" as "<", or a
 * child may have stood in the middle of a comment.
 */
function withoutMarkers(token: HtmlToken): string {
  if (!beginsMarker(token.source)) return token.source
  if (token.kind === 'open' || token.kind === 'close') return token.source.replaceAll('<!--', '&lt;!--')
  return token.kind === 'comment' ? '<!---->' : ''
}

/** A "<" at the end would make a tag of the text after it, once the markers between them are gone. */
function withoutOpenEnd(text: string): string {
  return text.replace(/<$/, '&lt;')
}

interface CleanParts {
  readonly parts: readonly (string | null)[]
  /** Which children are still there, in their new order. */
  readonly kept: readonly number[]
}

/**
 * Cleans the markup around the children in one piece, because the app's function closes what is open. A child comes back
 * only where its word still stands as text. In an attribute, a script, a drawing or a `select`, its own markup would mean
 * something else.
 */
function cleanParts(parts: readonly (string | null)[], clean: Clean, word: string): CleanParts {
  let count = 0
  const isText = parts.some((part) => part !== null && !isBlank(part))
  const html = parts.map((part) => part ?? `${word}${count++}z`).join('')
  if (!isText) return { parts, kept: Array.from({ length: count }, (_, index) => index) }

  const place = new RegExp(`${word}(\\d{1,9})z`)
  const kept = new Set<number>()
  const cleaned: (string | null)[] = []
  let choices = 0
  for (const token of tokenize(clean(html))) {
    // A tag or comment without an end would take in what comes after it.
    if (token.kind === 'broken') continue
    if (token.kind !== 'text') {
      if (token.kind === 'open' && token.name === 'select') choices++
      else if (token.kind === 'close' && token.name === 'select') choices = Math.max(0, choices - 1)
      cleaned.push(token.kind === 'raw' ? withoutOpenEnd(withoutMarkers(token)) : withoutMarkers(token))
      continue
    }
    for (const [index, piece] of withoutOpenEnd(token.source).split(place).entries()) {
      if (index % 2 === 0) {
        cleaned.push(piece)
      } else if (choices === 0 && Number(piece) < count && !kept.has(Number(piece))) {
        kept.add(Number(piece))
        cleaned.push(null)
      }
    }
  }
  return { parts: toParts(cleaned), kept: [...kept] }
}

function cleanTop(blocks: readonly Block[], clean: Clean, word: string): Block[] {
  const named = blocks.filter((block) => block.name !== null)
  const text = (part: string): Block => ({ name: null, attributes: {}, parts: [part], children: [] })

  // Markup can go around several blocks. When it would swallow one of them, each piece is cleaned alone.
  const whole = cleanParts(blocks.flatMap((block) => (block.name === null ? block.parts : [null])), clean, word)
  if (whole.kept.length === named.length && whole.kept.every((child, index) => child === index)) {
    let next = 0
    return whole.parts.map((part) => (part === null ? named[next++]! : text(part)))
  }
  return blocks.flatMap((block) => {
    if (block.name !== null) return [block]
    return cleanParts(block.parts, clean, word).parts.map((part) => text(part ?? ''))
  })
}

/**
 * Cleans the markup of every block with the app's function, which never sees a marker. When it takes out an element, the
 * blocks in it are gone, too. What the markers say stays as it is.
 */
export function cleanBlocks(content: string, clean: Clean): string {
  const word = unusedWord(content)
  const blocks = readBlocks(content)
  const all = [...blocks]
  for (let index = 0; index < all.length; index++) {
    for (const child of all[index]!.children) all.push(child)
  }
  const cleaned = new Map<Block, Block>()
  for (const block of all.reverse()) {
    if (block.name === null) continue
    const { parts, kept } = cleanParts(block.parts, clean, word)
    cleaned.set(block, changeBlock(block, { parts, children: kept.map((child) => cleaned.get(block.children[child]!)!) }))
  }
  return writeBlocks(cleanTop(blocks.map((block) => cleaned.get(block) ?? block), clean, word))
}
