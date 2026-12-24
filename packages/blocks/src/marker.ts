import { readAttributes, writeAttributes } from './json.js'
import type { Attributes, Block } from './types.js'

export interface Marker {
  readonly start: number
  readonly end: number
  readonly kind: 'open' | 'close' | 'empty'
  readonly name: string
  readonly attributes: Attributes
}

const WHITE = ' \t\n\r\f\v'
const NAME = '[a-z][a-z0-9_-]{0,199}'
const START = `<!--[ \\t\\n\\r\\f\\v]{1,99}(/?)wp:(${NAME}(?:/${NAME})?)(?=[ \\t\\n\\r\\f\\v])`

const BEGINNING = new RegExp(START)

/** Whether a marker begins in this markup, even when it does not end there. */
export function beginsMarker(markup: string): boolean {
  return BEGINNING.test(markup)
}

interface CommentEnd {
  readonly at: number
  readonly to: number
  /** "--!>" ends a comment in a browser, but no marker. */
  readonly isMarkerEnd: boolean
  readonly isEmpty: boolean
  /** Where the body of the comment ends, and where the white space at its end begins. */
  readonly bodyTo: number
  readonly textTo: number
}

function findEnd(content: string, from: number): CommentEnd | null {
  const pattern = /--!?>/g
  pattern.lastIndex = from
  const found = pattern.exec(content)
  if (!found) return null
  const isEmpty = content[found.index - 1] === '/'
  const bodyTo = isEmpty ? found.index - 1 : found.index
  let textTo = bodyTo
  while (textTo > from && WHITE.includes(content[textTo - 1]!)) textTo--
  return { at: found.index, to: pattern.lastIndex, isMarkerEnd: found[0] === '-->', isEmpty, bodyTo, textTo }
}

/**
 * The markers of a text, one after the other. A marker ends where a browser ends the comment, so nothing that a browser
 * shows is taken for a part of it.
 */
export function* readMarkers(content: string): Generator<Marker> {
  const starts = new RegExp(START, 'g')
  let end: CommentEnd | null = null
  for (let found = starts.exec(content); found; found = starts.exec(content)) {
    const nameTo = starts.lastIndex
    // Many beginnings can share one end, so it is looked for only once.
    if (!end || end.at < nameTo) end = findEnd(content, nameTo)
    if (!end) return
    if (!end.isMarkerEnd) continue

    let from = nameTo
    while (from < end.bodyTo && WHITE.includes(content[from]!)) from++
    const isBare = from >= end.bodyTo
    const closes = found[1] === '/'
    const hasJson = !isBare && content[from] === '{' && content[end.textTo - 1] === '}' && end.textTo < end.bodyTo
    if ((!isBare && !hasJson) || (closes && end.isEmpty)) continue

    const name = found[2]!
    yield {
      start: found.index,
      end: end.to,
      kind: closes ? 'close' : end.isEmpty ? 'empty' : 'open',
      name: fullName(name),
      attributes: (hasJson && readAttributes(content.slice(from, end.textTo))) || {},
    }
    starts.lastIndex = end.to
  }
}

/** Every service had a block of its own before. */
const OLDER_EMBED = 'core-embed/'

function fullName(name: string): string {
  if (name.startsWith(OLDER_EMBED)) return 'core/embed'
  return name.includes('/') ? name : `core/${name}`
}

/** Whether a marker names the block in a way that is no longer written. */
export function hasOlderName(marker: string): boolean {
  return marker.includes(`wp:${OLDER_EMBED}`)
}

function shortName(name: string): string {
  return name.startsWith('core/') ? name.slice(5) : name
}

export function openMarker(name: string, attributes: Attributes, isEmpty: boolean): string {
  const json = writeAttributes(attributes)
  return `<!-- wp:${shortName(name)} ${json === '{}' ? '' : `${json} `}${isEmpty ? '/' : ''}-->`
}

export function closeMarker(name: string): string {
  return `<!-- /wp:${shortName(name)} -->`
}

/** The name that a closing marker says. */
export function closedName(close: string): string {
  return fullName(/wp:([^\s]+)/.exec(close)?.[1] ?? '')
}

export function isEmptyMarker(open: string): boolean {
  return open.endsWith('/-->')
}

/** Whether the marker of the block says something that could not be read. */
export function isUnreadable(block: Block): boolean {
  return block.open !== undefined && Object.keys(block.attributes).length === 0 && /^<!--\s+wp:\S+\s+\{(?!\s*\})/.test(block.open)
}
