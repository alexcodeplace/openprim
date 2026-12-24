import { readClasses, readStyle } from './style.js'
import { isBlank, tokenize, VOID_ELEMENTS, type HtmlTag, type HtmlToken } from './tokens.js'
import { toParts } from './write.js'

type Parts = readonly (string | null)[]
type Piece = HtmlToken | null

function piecesOf(parts: Parts): Piece[] {
  return parts.flatMap((part): Piece[] => (part === null ? [null] : tokenize(part)))
}

/** Where the pieces stand that count: everything but white space between tags. */
function positionsOf(pieces: readonly Piece[]): number[] {
  return pieces.flatMap((piece, index) => (piece?.kind === 'text' && isBlank(piece.source) ? [] : [index]))
}

function sameClasses(a: string, b: string): boolean {
  const left = new Set(readClasses(a))
  const right = new Set(readClasses(b))
  return left.size === right.size && [...left].every((name) => right.has(name))
}

/** Nothing is the same in every unit, and an address is the same without its quotes. */
const sameValue = (value: string): string => value.replace(/(^|\s)0px(?=\s|$)/g, (_, before: string) => `${before}0`).replace(/url\(\s*(["'])([^"'()\s\\]*)\1\s*\)/gi, 'url($2)')

function sameStyle(a: string, b: string): boolean {
  // Sorting keeps the order of declarations with the same name, because the last one of them counts.
  const sorted = (style: string) => readStyle(style).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  const left = sorted(a)
  const right = sorted(b)
  return left.length === right.length && left.every(([name, value], index) => name === right[index]![0] && sameValue(value) === sameValue(right[index]![1]))
}

function sameTag(a: HtmlTag, b: HtmlTag): boolean {
  if (a.name !== b.name || a.lossy || b.lossy) return false
  if (a.slash !== b.slash && !VOID_ELEMENTS.has(a.name)) return false
  const names = Object.keys(a.attributes)
  if (names.length !== Object.keys(b.attributes).length) return false
  return names.every((name) => {
    if (!Object.hasOwn(b.attributes, name)) return false
    const left = a.attributes[name]!
    const right = b.attributes[name]!
    if (left === right) return true
    return name === 'class' ? sameClasses(left, right) : name === 'style' && sameStyle(left, right)
  })
}

function samePiece(a: Piece, b: Piece): boolean {
  if (a === null || b === null) return a === b
  if (a.source === b.source) return a.kind === b.kind
  return (a.kind === 'open' || a.kind === 'close') && a.kind === b.kind && sameTag(a, b as HtmlTag)
}

/**
 * Whether two markups mean the same. White space between tags, the order of attributes, classes and declarations, the
 * slash of a void tag, the way an attribute is escaped, `0` or `0px` and the quotes in `url()` do not count.
 */
export function sameMarkup(a: Parts, b: Parts): boolean {
  const left = piecesOf(a)
  const right = piecesOf(b)
  const leftAt = positionsOf(left)
  const rightAt = positionsOf(right)
  return leftAt.length === rightAt.length && leftAt.every((at, index) => samePiece(left[at]!, right[rightAt[index]!]!))
}

/**
 * `original` with what changed from `before` to `after`. The tags and texts around the change stay as they were written.
 * `before` must be the same markup as `original`.
 */
export function changeMarkup(original: Parts, before: Parts, after: Parts): Parts {
  const source = piecesOf(original)
  const old = piecesOf(before)
  const next = piecesOf(after)
  const equal = (a: Piece, b: Piece) => (a === null || b === null ? a === b : a.source === b.source)

  const most = Math.min(old.length, next.length)
  let head = 0
  while (head < most && equal(old[head]!, next[head]!)) head++
  if (head === old.length && head === next.length) return original
  let tail = 0
  while (tail < most - head && equal(old[old.length - 1 - tail]!, next[next.length - 1 - tail]!)) tail++

  const sourceAt = positionsOf(source)
  const oldAt = positionsOf(old)
  const kept = oldAt.filter((at) => at < head).length
  const keptLast = oldAt.filter((at) => at >= old.length - tail).length
  const changed = next.slice(
    kept > 0 ? oldAt[kept - 1]! + 1 : 0,
    keptLast > 0 ? next.length - old.length + oldAt[oldAt.length - keptLast]! : next.length,
  )
  return toParts([
    ...source.slice(0, kept > 0 ? sourceAt[kept - 1]! + 1 : 0),
    ...changed,
    ...(keptLast > 0 ? source.slice(sourceAt[sourceAt.length - keptLast]!) : []),
  ].map((piece) => piece?.source ?? null))
}
