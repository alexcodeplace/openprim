// Resolve CSS `anchor()` and `anchor-size()` inside a declaration value to pixels, for browsers
// that dropped the declaration because they lack anchor positioning. Pure: the anchor lookup and
// viewport come from the caller.
import type { Rect } from './area'

export type Direction = 'ltr' | 'rtl'

export function px(value: number): string {
  return `${Math.round(value * 100) / 100}px`
}

const X_PROPERTIES = /^(?:left|right|width|min-width|max-width|margin-left|margin-right|inset-inline(?:-start|-end)?|margin-inline(?:-start|-end)?)$/

/** Physical inset side an inset property resolves to, or null when it is not a single inset. */
function insetSide(property: string, direction: Direction): 'top' | 'bottom' | 'left' | 'right' | null {
  switch (property) {
    case 'top':
    case 'inset-block-start':
      return 'top'
    case 'bottom':
    case 'inset-block-end':
      return 'bottom'
    case 'left':
      return 'left'
    case 'right':
      return 'right'
    case 'inset-inline-start':
      return direction === 'rtl' ? 'right' : 'left'
    case 'inset-inline-end':
      return direction === 'rtl' ? 'left' : 'right'
    default:
      return null
  }
}

export interface ResolveContext {
  readonly property: string
  readonly direction: Direction
  readonly viewport: { readonly width: number; readonly height: number }
  readonly anchorFor: (name: string | null) => Rect | null
}

/** Coordinate of `anchor(<side>)` along the inset's axis, in viewport pixels. */
function anchorEdge(side: string, rect: Rect, inset: 'top' | 'bottom' | 'left' | 'right', direction: Direction): number | null {
  const vertical = inset === 'top' || inset === 'bottom'
  const [start, end] = vertical ? [rect.top, rect.bottom] : direction === 'rtl' ? [rect.right, rect.left] : [rect.left, rect.right]
  const percent = /^(-?[\d.]+)%$/.exec(side)
  if (percent) return start + ((end - start) * Number(percent[1])) / 100
  switch (side) {
    case 'top':
      return vertical ? rect.top : null
    case 'bottom':
      return vertical ? rect.bottom : null
    case 'left':
      return vertical ? null : rect.left
    case 'right':
      return vertical ? null : rect.right
    case 'start':
    case 'self-start':
      return start
    case 'end':
    case 'self-end':
      return end
    case 'center':
      return (start + end) / 2
    case 'inside':
      return inset === 'top' || inset === 'left' ? (vertical ? rect.top : rect.left) : vertical ? rect.bottom : rect.right
    case 'outside':
      return inset === 'top' || inset === 'left' ? (vertical ? rect.bottom : rect.right) : vertical ? rect.top : rect.left
    default:
      return null
  }
}

function resolveFunction(kind: 'anchor' | 'anchor-size', args: string, context: ResolveContext): string | null {
  const commaAt = (() => {
    let depth = 0
    for (let index = 0; index < args.length; index++) {
      const char = args[index]
      if (char === '(') depth++
      else if (char === ')') depth--
      else if (char === ',' && depth === 0) return index
    }
    return -1
  })()
  const head = (commaAt < 0 ? args : args.slice(0, commaAt)).trim().split(/\s+/).filter(Boolean)
  const fallback = commaAt < 0 ? null : args.slice(commaAt + 1).trim()
  const name = head[0]?.startsWith('--') ? (head.shift() as string) : null
  const rect = context.anchorFor(name)
  if (!rect) return fallback
  if (kind === 'anchor-size') {
    const size = head[0] ?? (X_PROPERTIES.test(context.property) ? 'width' : 'height')
    const horizontal = size === 'width' || size === 'inline' || size === 'self-inline'
    const vertical = size === 'height' || size === 'block' || size === 'self-block'
    if (!horizontal && !vertical) return fallback
    return px(horizontal ? rect.right - rect.left : rect.bottom - rect.top)
  }
  const inset = insetSide(context.property, context.direction)
  const side = head[0]
  if (!inset || !side) return fallback
  const coordinate = anchorEdge(side, rect, inset, context.direction)
  if (coordinate === null) return fallback
  const { width, height } = context.viewport
  return px(inset === 'top' ? coordinate : inset === 'left' ? coordinate : inset === 'bottom' ? height - coordinate : width - coordinate)
}

/** Replace every `anchor()`/`anchor-size()` in a value with pixels; null when one cannot resolve. */
export function resolveAnchorFunctions(value: string, context: ResolveContext, only?: { readonly anchor: boolean; readonly size: boolean }): string | null {
  let output = ''
  let index = 0
  const pattern = /(?<![\w-])(anchor-size|anchor)\(/gi
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
    const kind = (match[1] as string).toLowerCase() as 'anchor' | 'anchor-size'
    if (only && !(kind === 'anchor' ? only.anchor : only.size)) continue
    let depth = 1
    let end = pattern.lastIndex
    for (; end < value.length && depth > 0; end++) {
      if (value[end] === '(') depth++
      else if (value[end] === ')') depth--
    }
    if (depth !== 0) return null
    const inner = value.slice(pattern.lastIndex, end - 1)
    const nested = resolveAnchorFunctions(inner, context, only)
    if (nested === null) return null
    const resolved = resolveFunction(kind, nested, context)
    if (resolved === null) return null
    output += value.slice(index, match.index) + resolved
    index = end
    pattern.lastIndex = end
  }
  return output + value.slice(index)
}

