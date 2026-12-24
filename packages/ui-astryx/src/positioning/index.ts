// Anchor-positioning fallback for Astryx layers (dropdowns, selector lists, popovers, tooltips).
//
// Why: Astryx places every context layer with CSS anchor positioning that it writes from
// JavaScript as inline styles (`anchor-name` on the trigger; `position-anchor`, `position-area`
// and `position-try-fallbacks` on the popover) and sizes some layers with `anchor-size()`.
// Browsers without anchor positioning (Firefox before 147, Safari before 26) drop all of it, and
// the popover opens at the top-left corner of the window (owner report, Firefox 140.16.0esr,
// 2026-09-27). Build-time CSS checks cannot see inline styles set by scripts.
//
// What: when the browser lacks the feature, this watches popovers open and places them next to
// their anchor from the same inline values Astryx wrote, including the flips listed in
// `position-try-fallbacks`, and re-applies stylesheet `anchor()`/`anchor-size()` declarations the
// browser dropped. It follows scroll, resize and size changes while a layer is open. Where the
// browser supports anchor positioning it does nothing at all.
//
// Usage (once per document, on the client, before or after layers mount):
//
//   import { installAnchorPositioningFallback } from '@openprim/ui-astryx/positioning'
//   installAnchorPositioningFallback()
//
// This module imports nothing, so a page script can load it without pulling Astryx in.
import { candidateAreas, parsePositionArea, placeLayer, type Rect } from './area'
import { AnchorDeclarationIndex, type AnchorDeclaration } from './stylesheets'
import { px, resolveAnchorFunctions, type Direction } from './functions'

/** A window with its constructors (the DOM lib types them on globalThis, not on Window). */
type View = Window & typeof globalThis

/** Which parts of CSS anchor positioning the browser implements natively. */
export interface AnchorPositioningSupport {
  /** `anchor-name`, `position-anchor`, `position-area` (with `self-*` keywords) and `anchor()`. */
  readonly position: boolean
  /** `anchor-size()`. */
  readonly size: boolean
}

export interface AnchorPositioningFallbackOptions {
  /** Document to serve. Defaults to the global `document`; without one the call does nothing. */
  readonly document?: Document
}

/** Releases one installation; the fallback stops when every installation is released. */
export type AnchorPositioningFallbackDisposer = () => void

const NOOP: AnchorPositioningFallbackDisposer = () => undefined

/**
 * Feature-detects anchor positioning in a window. The probes are the exact value shapes Astryx
 * writes: an engine may know `anchor-name` yet reject the `self-*` position-area keywords.
 * A window without `CSS.supports` reports no support.
 */
export function anchorPositioningSupport(view: Window | null | undefined = typeof window === 'undefined' ? undefined : window): AnchorPositioningSupport {
  const css = (view as View | null | undefined)?.CSS
  if (!css || typeof css.supports !== 'function') return { position: false, size: false }
  const supports = (property: string, value: string) => css.supports(property, value)
  return {
    position: supports('anchor-name', '--a') && supports('position-anchor', '--a') && supports('position-area', 'self-block-end span-self-inline-end') && supports('top', 'anchor(top)'),
    size: supports('min-width', 'anchor-size(width)'),
  }
}

interface Installation {
  count: number
  readonly dispose: () => void
}

const installations = new WeakMap<Document, Installation>()

/**
 * Starts the fallback for a document when its browser lacks anchor positioning and returns a
 * disposer. Idempotent: repeated calls share one watcher (reference counted). On the server, and
 * in browsers with full native support, it does nothing and returns a no-op disposer.
 */
export function installAnchorPositioningFallback(options: AnchorPositioningFallbackOptions = {}): AnchorPositioningFallbackDisposer {
  const doc = options.document ?? (typeof document === 'undefined' ? undefined : document)
  const view = (doc?.defaultView ?? null) as View | null
  if (!doc || !view) return NOOP
  const support = anchorPositioningSupport(view)
  if (support.position && support.size) return NOOP
  let installation = installations.get(doc)
  if (!installation) {
    installation = { count: 0, dispose: startFallback(doc, view, support) }
    installations.set(doc, installation)
  }
  installation.count++
  const current = installation
  let released = false
  return () => {
    if (released) return
    released = true
    current.count--
    if (current.count === 0) {
      current.dispose()
      installations.delete(doc)
    }
  }
}

type InlineProperty = 'anchor-name' | 'position-anchor' | 'position-area' | 'position-try-fallbacks' | 'position-try-options'

// Built once: inlineValue runs for every element during an anchor lookup.
const STYLE_ATTRIBUTE_PATTERNS: Record<InlineProperty, RegExp> = {
  'anchor-name': /(?:^|;)\s*anchor-name\s*:\s*([^;]+)/i,
  'position-anchor': /(?:^|;)\s*position-anchor\s*:\s*([^;]+)/i,
  'position-area': /(?:^|;)\s*position-area\s*:\s*([^;]+)/i,
  'position-try-fallbacks': /(?:^|;)\s*position-try-fallbacks\s*:\s*([^;]+)/i,
  'position-try-options': /(?:^|;)\s*position-try-options\s*:\s*([^;]+)/i,
}

/** A style value a script wrote: native property, the JS expando an unknown property becomes, or the style attribute. */
function inlineValue(element: Element, camel: string, dashed: InlineProperty): string {
  const style = (element as HTMLElement).style as (CSSStyleDeclaration & Record<string, unknown>) | undefined
  if (!style) return ''
  const own = style[camel]
  if (typeof own === 'string' && own.trim()) return own.trim()
  const native = style.getPropertyValue(dashed)
  if (native.trim()) return native.trim()
  const attribute = element.getAttribute('style')
  if (!attribute) return ''
  const match = STYLE_ATTRIBUTE_PATTERNS[dashed].exec(attribute)
  return match?.[1]?.trim() ?? ''
}

function anchorNamesOf(element: Element): string[] {
  return inlineValue(element, 'anchorName', 'anchor-name')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)
}

interface Tracked {
  readonly anchors: Set<Element>
  /** Anchor names this layer resolved; forgotten when it closes so the cache stays bounded. */
  readonly names: Set<string>
  /** Anchor boxes at the last placement; a change means the anchor moved without an event. */
  lastAnchorBoxes: string
}

function boxKey(rect: Rect): string {
  return `${rect.left},${rect.top},${rect.right},${rect.bottom}`
}

function startFallback(doc: Document, view: View, support: AnchorPositioningSupport): () => void {
  const open = new Map<HTMLElement, Tracked>()
  const anchorCache = new Map<string, Element>()
  const index = new AnchorDeclarationIndex(doc)
  const observer = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(() => schedule()) : null
  // Astryx changes a layer's margins after it opens (a Selector overlays its selected option on
  // the trigger with a measured negative margin); style and class changes place it again.
  const mutations = typeof view.MutationObserver === 'function' ? new view.MutationObserver(() => schedule()) : null
  let frame = 0
  let listening = false
  let disposed = false

  const viewport = () => ({ width: doc.documentElement.clientWidth || view.innerWidth, height: doc.documentElement.clientHeight || view.innerHeight })

  const findAnchor = (name: string): Element | null => {
    const cached = anchorCache.get(name)
    if (cached?.isConnected && anchorNamesOf(cached).includes(name)) return cached
    anchorCache.delete(name)
    for (const element of Array.from(doc.querySelectorAll('*'))) {
      if (anchorNamesOf(element).includes(name)) {
        anchorCache.set(name, element)
        return element
      }
    }
    return null
  }

  const isOpen = (element: HTMLElement) => {
    try {
      return element.matches(':popover-open')
    } catch {
      return true
    }
  }

  const listen = (on: boolean) => {
    if (on === listening) return
    listening = on
    const method = on ? 'addEventListener' : 'removeEventListener'
    view[method]('scroll', schedule, { capture: true, passive: true } as AddEventListenerOptions)
    view[method]('resize', schedule)
    if (on) watchAnchors()
    if (!on) {
      observer?.disconnect()
      mutations?.disconnect()
      if (watchFrame) view.cancelAnimationFrame(watchFrame)
      watchFrame = 0
    }
  }

  // Anchors also move without any event: layout shifts, a scroll lock hiding the scrollbar, late
  // fonts or content above. Native anchor positioning follows them, so while a layer is open
  // compare its anchors' boxes once per frame and place it again only when one moved.
  let watchFrame = 0
  const anchorBoxes = (tracked: Tracked) => Array.from(tracked.anchors, anchor => boxKey(anchor.getBoundingClientRect())).join('|')
  const watchAnchors = () => {
    if (watchFrame || disposed) return
    const tick = () => {
      watchFrame = 0
      if (disposed || open.size === 0) return
      for (const [layer, tracked] of Array.from(open)) {
        if (anchorBoxes(tracked) !== tracked.lastAnchorBoxes) position(layer)
      }
      watchFrame = view.requestAnimationFrame(tick)
    }
    watchFrame = view.requestAnimationFrame(tick)
  }

  const untrack = (element: HTMLElement) => {
    const tracked = open.get(element)
    open.delete(element)
    for (const name of tracked?.names ?? []) {
      if (![...open.values()].some(other => other.names.has(name))) anchorCache.delete(name)
    }
    if (open.size === 0) listen(false)
    else {
      observer?.disconnect()
      mutations?.disconnect()
      for (const [layer, tracked] of open) {
        observer?.observe(layer)
        mutations?.observe(layer, { attributes: true, attributeFilter: ['style', 'class'] })
        for (const anchor of tracked.anchors) observer?.observe(anchor)
      }
    }
  }

  // What this fallback last wrote per layer. Browsers re-serialize values (`calc(1px + 2px)`
  // reads back as `calc(3px)`), so comparing with the style itself would rewrite every pass and
  // wake the mutation observer forever.
  const written = new WeakMap<HTMLElement, Map<string, string>>()
  const setStyle = (element: HTMLElement, property: string, value: string) => {
    let values = written.get(element)
    if (!values) {
      values = new Map()
      written.set(element, values)
    }
    if (values.get(property) === value && element.style.getPropertyValue(property) !== '') return
    values.set(property, value)
    element.style.setProperty(property, value)
  }
  const accepts = (property: string, value: string) => {
    const css = view.CSS
    return !css || typeof css.supports !== 'function' || css.supports(property, value)
  }

  const position = (element: HTMLElement) => {
    const tracked = open.get(element)
    if (!tracked) return
    if (!element.isConnected || !isOpen(element)) {
      untrack(element)
      return
    }
    const direction: Direction = view.getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr'
    const defaultName = inlineValue(element, 'positionAnchor', 'position-anchor') || null
    const anchorFor = (name: string | null): Rect | null => {
      const key = name ?? defaultName
      if (key) tracked.names.add(key)
      const anchor = key ? findAnchor(key) : null
      if (!anchor) return null
      if (!tracked.anchors.has(anchor)) {
        tracked.anchors.add(anchor)
        observer?.observe(anchor)
      }
      return anchor.getBoundingClientRect()
    }

    // 1. Stylesheet declarations the browser dropped (`min-width: anchor-size(width)`, ...).
    const only = { anchor: !support.position, size: !support.size }
    const declarations: readonly AnchorDeclaration[] = index.declarationsFor(element)
    const resolvedByProperty = new Map<string, string>()
    for (const { property, value } of declarations) {
      const resolved = resolveAnchorFunctions(value, { property, direction, viewport: viewport(), anchorFor }, only)
      // Several declarations of one property are progressive enhancement: like the browser,
      // keep the last one it can parse.
      if (resolved !== null && resolved !== value && accepts(property, resolved)) resolvedByProperty.set(property, resolved)
    }
    for (const [property, value] of resolvedByProperty) setStyle(element, property, value)

    // 2. The inline position-area placement.
    tracked.lastAnchorBoxes = anchorBoxes(tracked)
    if (support.position || !defaultName) return
    const areaValue = inlineValue(element, 'positionArea', 'position-area')
    const base = areaValue ? parsePositionArea(areaValue, direction) : null
    const anchorRect = anchorFor(null)
    if (!base || !anchorRect) return
    const fallbacks = inlineValue(element, 'positionTryFallbacks', 'position-try-fallbacks') || inlineValue(element, 'positionTryOptions', 'position-try-options')
    // Measure where the layer is now. On first open that is the popover's initial box (inset 0,
    // the whole viewport available); later passes measure the placed box, so the style only
    // changes when the anchor, the layer or the viewport moved.
    const computed = view.getComputedStyle(element)
    const box = element.getBoundingClientRect()
    const margins = {
      top: Number.parseFloat(computed.marginTop) || 0,
      right: Number.parseFloat(computed.marginRight) || 0,
      bottom: Number.parseFloat(computed.marginBottom) || 0,
      left: Number.parseFloat(computed.marginLeft) || 0,
    }
    // Anchor positioning places the layout box; transforms (Astryx layers scale in while they
    // open) apply on top. The bounding rect includes the transform, so take the size from the
    // layout (offsetWidth/offsetHeight) and never derive the origin from a transformed box.
    const width = element.offsetWidth || box.width
    const height = element.offsetHeight || box.height
    const placement = placeLayer(candidateAreas(base, fallbacks, direction), anchorRect, { width, height, margins }, viewport())
    // A layer in the top layer is fixed to the viewport: its offsets are viewport coordinates.
    // Anywhere else (no Popover API, or a transformed/contained ancestor) derive the containing
    // block's origin from the current box.
    const inTopLayer = computed.position === 'fixed' && isOpen(element)
    const transformed = computed.transform !== '' && computed.transform !== 'none'
    const originLeft = inTopLayer || transformed ? 0 : box.left - margins.left - (Number.parseFloat(computed.left) || 0)
    const originTop = inTopLayer || transformed ? 0 : box.top - margins.top - (Number.parseFloat(computed.top) || 0)
    setStyle(element, 'right', 'auto')
    setStyle(element, 'bottom', 'auto')
    setStyle(element, 'left', px(placement.left - originLeft))
    setStyle(element, 'top', px(placement.top - originTop))
    tracked.lastAnchorBoxes = anchorBoxes(tracked)
  }

  const repositionAll = () => {
    frame = 0
    for (const element of Array.from(open.keys())) position(element)
  }

  function schedule() {
    if (disposed || frame) return
    frame = view.requestAnimationFrame(repositionAll)
  }

  const track = (element: HTMLElement) => {
    if (disposed) return
    const hasInlineAnchor = Boolean(inlineValue(element, 'positionAnchor', 'position-anchor'))
    if (!hasInlineAnchor && index.declarationsFor(element).length === 0) return
    if (!open.has(element)) {
      open.set(element, { anchors: new Set(), names: new Set(), lastAnchorBoxes: '' })
      observer?.observe(element)
      mutations?.observe(element, { attributes: true, attributeFilter: ['style', 'class'] })
      listen(true)
    }
    position(element)
    // Stylesheets can arrive with lazily loaded islands; place again once any new one is read.
    void index.refresh().then(() => {
      if (open.has(element)) position(element)
    })
  }

  const onBeforeToggle = (event: Event) => {
    const target = event.target
    if (!(target instanceof view.HTMLElement) || (event as ToggleEvent).newState !== 'open') return
    // beforetoggle fires inside showPopover(), before the layer is shown. A microtask runs once
    // the showing script returns and before the next paint, so the layer never paints at 0,0.
    view.queueMicrotask(() => track(target))
  }

  const onToggle = (event: Event) => {
    const target = event.target
    if (!(target instanceof view.HTMLElement)) return
    if ((event as ToggleEvent).newState === 'open') track(target)
    else if (open.has(target)) untrack(target)
  }

  doc.addEventListener('beforetoggle', onBeforeToggle, true)
  doc.addEventListener('toggle', onToggle, true)
  void index.refresh().then(() => {
    for (const element of Array.from(open.keys())) position(element)
  })

  return () => {
    disposed = true
    doc.removeEventListener('beforetoggle', onBeforeToggle, true)
    doc.removeEventListener('toggle', onToggle, true)
    listen(false)
    if (frame) view.cancelAnimationFrame(frame)
    open.clear()
    anchorCache.clear()
  }
}
