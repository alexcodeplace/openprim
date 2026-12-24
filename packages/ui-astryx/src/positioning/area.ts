// Pure geometry for the anchor-positioning fallback: parse the `position-area` and
// `position-try-fallbacks` values a layer carries, then place its box next to its anchor the way
// a browser with CSS anchor positioning would. No DOM access here, so every rule is unit-testable.
//
// Horizontal writing modes only (the x axis is the inline axis). Inline-axis keywords follow the
// layer's own `direction`, as `self-*` keywords do natively; Astryx preserves `direction` on
// portaled layers, and the top layer's containing block is the viewport, so the plain logical
// family resolves the same way for every layer this fallback serves.

/** Where a layer sits on one axis, relative to the anchor's two edges on that axis. */
export type Track = 'start' | 'end' | 'center' | 'span-start' | 'span-end' | 'span-all'

export interface Area {
  readonly x: Track
  readonly y: Track
}

export interface Rect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface Margins {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

export interface LayerBox {
  /** Border-box size of the layer. */
  readonly width: number
  readonly height: number
  /** Used margins of the layer (the gap Astryx's `offset` creates). */
  readonly margins: Margins
}

export interface Placement {
  /** Values for the CSS `left`/`top` of a fixed-position layer (margin-box origin). */
  readonly left: number
  readonly top: number
  readonly area: Area
}

type Axis = 'x' | 'y' | 'either'
interface Keyword {
  readonly axis: Axis
  readonly track: Track
}

const PHYSICAL: Record<string, Keyword> = {
  top: { axis: 'y', track: 'start' },
  bottom: { axis: 'y', track: 'end' },
  left: { axis: 'x', track: 'start' },
  right: { axis: 'x', track: 'end' },
  'span-top': { axis: 'y', track: 'span-start' },
  'span-bottom': { axis: 'y', track: 'span-end' },
  'span-left': { axis: 'x', track: 'span-start' },
  'span-right': { axis: 'x', track: 'span-end' },
  center: { axis: 'either', track: 'center' },
  'span-all': { axis: 'either', track: 'span-all' },
}

const MIRROR: Record<Track, Track> = {
  start: 'end',
  end: 'start',
  'span-start': 'span-end',
  'span-end': 'span-start',
  center: 'center',
  'span-all': 'span-all',
}

function logicalKeyword(word: string, rtl: boolean): Keyword | null {
  const match = /^(span-)?(?:self-)?(block|inline|x|y)?-?(start|end)$/.exec(word)
  if (!match) return null
  const [, span, axisWord, edge] = match
  let track: Track = span ? (edge === 'start' ? 'span-start' : 'span-end') : (edge as Track)
  if (axisWord === undefined) return { axis: 'either', track }
  const axis: Axis = axisWord === 'block' || axisWord === 'y' ? 'y' : 'x'
  if (axis === 'x' && rtl) track = MIRROR[track]
  return { axis, track }
}

function keyword(word: string, rtl: boolean): Keyword | null {
  return PHYSICAL[word] ?? logicalKeyword(word, rtl)
}

/**
 * Parse one `position-area` value (`self-block-end span-self-inline-end`, `top span-left`,
 * `center`, ...). Returns null for values this fallback does not understand, so the caller can
 * leave the layer alone rather than guess.
 */
export function parsePositionArea(value: string, direction: 'ltr' | 'rtl'): Area | null {
  const words = value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0 || words.length > 2 || words[0] === 'none') return null
  const rtl = direction === 'rtl'
  const parsed = words.map(word => keyword(word, rtl))
  if (parsed.some(entry => entry === null)) return null
  const first = parsed[0] as Keyword
  const second = parsed[1] ?? undefined
  // Ambiguous keywords (`start`, `span-end`, `center`, ...) are logical: on the inline (x) axis
  // they follow the direction. MIRROR leaves `center` and `span-all` unchanged.
  const inline = (entry: Keyword) => (entry.axis === 'either' && rtl ? MIRROR[entry.track] : entry.track)
  if (second === undefined) {
    // A lone ambiguous keyword applies to both axes; a lone axis keyword leaves the other axis
    // spanning the whole containing block.
    if (first.axis === 'either') return { x: inline(first), y: first.track }
    return first.axis === 'x' ? { x: first.track, y: 'span-all' } : { x: 'span-all', y: first.track }
  }
  if (first.axis !== 'either' && first.axis === second.axis) return null
  // An ambiguous keyword takes whichever axis is left; two ambiguous ones mean block, then inline.
  const firstIsBlock = first.axis === 'y' || (first.axis === 'either' && second.axis !== 'y')
  const y = firstIsBlock ? first : second
  const x = firstIsBlock ? second : first
  return { x: inline(x), y: y.track }
}

/** Split a comma list at top level (commas inside parentheses stay put). */
function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(') depth++
    else if (char === ')') depth = Math.max(0, depth - 1)
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts.map(part => part.trim()).filter(Boolean)
}

/**
 * The candidate areas a browser would try, in order: the base area, then every entry of
 * `position-try-fallbacks` it can express (`flip-block`, `flip-inline`, their combination, and
 * plain `position-area` values). Entries naming an `@position-try` rule, and `flip-start`, are
 * skipped: this fallback cannot read such rules.
 */
export function candidateAreas(base: Area, fallbacks: string, direction: 'ltr' | 'rtl'): Area[] {
  const areas: Area[] = [base]
  for (const entry of splitTopLevel(fallbacks)) {
    const text = entry.toLowerCase()
    const words = text.split(/\s+/)
    if (words.every(word => word === 'flip-block' || word === 'flip-inline')) {
      let area = base
      for (const word of words) {
        area = word === 'flip-block' ? { x: area.x, y: MIRROR[area.y] } : { x: MIRROR[area.x], y: area.y }
      }
      areas.push(area)
      continue
    }
    const inner = /^position-area\((.*)\)$/.exec(text)?.[1] ?? text
    const area = parsePositionArea(inner, direction)
    if (area) areas.push(area)
  }
  return areas
}

function edge(track: Track, anchorStart: number, anchorEnd: number, size: number, before: number, after: number): number {
  // Returns the border-box start coordinate. `before`/`after` are the margins on the start and
  // end sides of the layer on this axis.
  switch (track) {
    case 'start':
      return anchorStart - after - size
    case 'end':
      return anchorEnd + before
    case 'span-start':
      return anchorEnd - after - size
    case 'span-end':
      return anchorStart + before
    default:
      return (anchorStart + anchorEnd) / 2 - (size + before + after) / 2 + before
  }
}

function place(area: Area, flipX: boolean, flipY: boolean, anchor: Rect, layer: LayerBox) {
  // A flip mirrors margins too (the offset gap stays between anchor and layer).
  const m = layer.margins
  const [left, right] = flipX ? [m.right, m.left] : [m.left, m.right]
  const [top, bottom] = flipY ? [m.bottom, m.top] : [m.top, m.bottom]
  const x = edge(area.x, anchor.left, anchor.right, layer.width, left, right)
  const y = edge(area.y, anchor.top, anchor.bottom, layer.height, top, bottom)
  return {
    border: { left: x, top: y, right: x + layer.width, bottom: y + layer.height },
    margin: { left: x - left, top: y - top, right: x + layer.width + right, bottom: y + layer.height + bottom },
    css: { left: x - m.left, top: y - m.top },
  }
}

/**
 * Choose the first candidate whose margin box stays inside the viewport, as
 * `position-try-fallbacks` does; when none fits, keep the base area (the browser rule).
 */
export function placeLayer(candidates: readonly Area[], anchor: Rect, layer: LayerBox, viewport: { readonly width: number; readonly height: number }): Placement {
  const base = candidates[0]
  if (base === undefined) throw new RangeError('placeLayer needs at least one candidate area')
  for (const area of candidates) {
    const placed = place(area, area.x !== base.x && MIRROR[base.x] === area.x, area.y !== base.y && MIRROR[base.y] === area.y, anchor, layer)
    const box = placed.margin
    const fits = box.left >= -0.5 && box.top >= -0.5 && box.right <= viewport.width + 0.5 && box.bottom <= viewport.height + 0.5
    if (fits) return { ...placed.css, area }
  }
  return { ...place(base, false, false, anchor, layer).css, area: base }
}
