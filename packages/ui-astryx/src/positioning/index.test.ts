import { afterEach, describe, expect, it, vi } from 'vitest'
import { anchorPositioningSupport, installAnchorPositioningFallback } from './index'
import { candidateAreas, parsePositionArea, placeLayer, type Rect } from './area'
import { resolveAnchorFunctions } from './functions'
import { collectAnchorDeclarations } from './stylesheets'

// These tests pin the anchor positioning contract and geometry rules.

const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height })
const noMargins = { top: 0, right: 0, bottom: 0, left: 0 }
const viewport = { width: 1000, height: 800 }

function fakeWindow(supported: (property: string, value: string) => boolean): Window {
  return { CSS: { supports: supported } } as unknown as Window
}

describe('anchorPositioningSupport', () => {
  it('reports full support only when every value shape Astryx writes parses', () => {
    expect(anchorPositioningSupport(fakeWindow(() => true))).toEqual({ position: true, size: true })
    // An engine that knows anchor-name but not the self-* position-area keywords is not enough.
    const noSelfKeywords = fakeWindow((property, value) => !(property === 'position-area' && value.startsWith('self-')))
    expect(anchorPositioningSupport(noSelfKeywords)).toEqual({ position: false, size: true })
    expect(anchorPositioningSupport(fakeWindow(property => property !== 'min-width'))).toEqual({ position: true, size: false })
  })

  it('reports no support without CSS.supports (old engines, server)', () => {
    expect(anchorPositioningSupport({} as Window)).toEqual({ position: false, size: false })
    expect(anchorPositioningSupport(null)).toEqual({ position: false, size: false })
  })
})

describe('installAnchorPositioningFallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does nothing where the browser positions natively', () => {
    const addEventListener = vi.fn()
    const doc = { defaultView: fakeWindow(() => true), addEventListener } as unknown as Document
    const dispose = installAnchorPositioningFallback({ document: doc })
    expect(addEventListener).not.toHaveBeenCalled()
    expect(() => dispose()).not.toThrow()
  })

  it('does nothing without a document (server rendering)', () => {
    vi.stubGlobal('document', undefined)
    expect(() => installAnchorPositioningFallback()()).not.toThrow()
  })

  it('shares one watcher per document and stops when the last installation is released', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const first = installAnchorPositioningFallback({ document })
    const second = installAnchorPositioningFallback({ document })
    expect(add.mock.calls.filter(([type]) => type === 'toggle')).toHaveLength(1)
    first()
    first()
    expect(remove.mock.calls.filter(([type]) => type === 'toggle')).toHaveLength(0)
    second()
    expect(remove.mock.calls.filter(([type]) => type === 'toggle')).toHaveLength(1)
  })

  it('places the layout box, ignoring the scale-in transform of an opening layer', () => {
    const dispose = installAnchorPositioningFallback({ document })
    const trigger = document.createElement('button')
    const layer = document.createElement('div')
    Object.assign(trigger.style, { anchorName: '--astryx-layer-r2' })
    Object.assign(layer.style, { positionAnchor: '--astryx-layer-r2', positionArea: 'self-block-end span-self-inline-end', transform: 'scale(0.97)' })
    layer.setAttribute('popover', 'manual')
    document.body.append(trigger, layer)
    const matches = layer.matches.bind(layer)
    vi.spyOn(layer, 'matches').mockImplementation((selector: string) => selector === ':popover-open' || matches(selector))
    trigger.getBoundingClientRect = () => DOMRect.fromRect({ x: 60, y: 100, width: 1320, height: 32 })
    // Mid-animation: the transformed box is 3% smaller and centred, 20px in from its layout box.
    layer.getBoundingClientRect = () => DOMRect.fromRect({ x: 20, y: 3, width: 1280, height: 194 })
    Object.defineProperty(layer, 'offsetWidth', { value: 1320 })
    Object.defineProperty(layer, 'offsetHeight', { value: 200 })
    layer.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'open' }))
    expect(layer.style.left).toBe('60px')
    expect(layer.style.top).toBe('132px')
    dispose()
    trigger.remove()
    layer.remove()
  })

  it('places an opened layer under its anchor from the inline values Astryx writes', async () => {
    const dispose = installAnchorPositioningFallback({ document })
    const trigger = document.createElement('button')
    const layer = document.createElement('div')
    // jsdom, like Firefox 140, does not know these properties: they live as script expandos.
    Object.assign(trigger.style, { anchorName: '--astryx-layer-r1' })
    Object.assign(layer.style, { positionAnchor: '--astryx-layer-r1', positionArea: 'self-block-end span-self-inline-end', positionTryFallbacks: 'flip-block, flip-inline, flip-block flip-inline' })
    layer.setAttribute('popover', 'manual')
    document.body.append(trigger, layer)
    trigger.getBoundingClientRect = () => DOMRect.fromRect({ x: 300, y: 100, width: 200, height: 32 })
    layer.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 240, height: 180 })
    // jsdom has no top layer: report the popover open the way a browser does after showPopover().
    const matches = layer.matches.bind(layer)
    vi.spyOn(layer, 'matches').mockImplementation((selector: string) => selector === ':popover-open' || matches(selector))
    const toggle = Object.assign(new Event('toggle'), { newState: 'open' })
    layer.dispatchEvent(toggle)
    expect(layer.style.left).toBe('300px')
    expect(layer.style.top).toBe('132px')
    dispose()
    trigger.remove()
    layer.remove()
  })
})

describe('position-area geometry', () => {
  it('reads the self-* family Astryx writes, mirrored in right-to-left', () => {
    expect(parsePositionArea('self-block-end span-self-inline-end', 'ltr')).toEqual({ x: 'span-end', y: 'end' })
    expect(parsePositionArea('self-block-end span-self-inline-end', 'rtl')).toEqual({ x: 'span-start', y: 'end' })
    expect(parsePositionArea('self-inline-start span-self-block-end', 'ltr')).toEqual({ x: 'start', y: 'span-end' })
    expect(parsePositionArea('self-block-start', 'ltr')).toEqual({ x: 'span-all', y: 'start' })
    expect(parsePositionArea('center', 'ltr')).toEqual({ x: 'center', y: 'center' })
    expect(parsePositionArea('top span-left', 'rtl')).toEqual({ x: 'span-start', y: 'start' })
    expect(parsePositionArea('start end', 'rtl')).toEqual({ x: 'start', y: 'start' })
    expect(parsePositionArea('top bottom', 'ltr')).toBeNull()
    expect(parsePositionArea('anchor-center', 'ltr')).toBeNull()
  })

  it('places below and aligned to the start edge, with the offset margin as the gap', () => {
    const area = parsePositionArea('self-block-end span-self-inline-end', 'ltr')!
    const placed = placeLayer([area], rect(300, 100, 200, 32), { width: 240, height: 180, margins: { ...noMargins, top: 4, bottom: 4 } }, viewport)
    expect(placed).toMatchObject({ left: 300, top: 132 })
  })

  it('flips above when the layer would leave the viewport, keeping the gap on the anchor side', () => {
    const base = parsePositionArea('self-block-end span-self-inline-end', 'ltr')!
    const candidates = candidateAreas(base, 'flip-block, flip-inline, flip-block flip-inline', 'ltr')
    const placed = placeLayer(candidates, rect(300, 700, 200, 32), { width: 240, height: 180, margins: { ...noMargins, top: 4, bottom: 4 } }, viewport)
    expect(placed.area).toEqual({ x: 'span-end', y: 'start' })
    // Border box bottom sits 4px (the mirrored margin) above the anchor: top = 700 - 4 - 180; the
    // CSS top is the margin-box origin, 4px higher.
    expect(placed.top).toBe(700 - 4 - 180 - 4)
  })

  it('keeps the base area when no candidate fits', () => {
    const base = parsePositionArea('self-block-end', 'ltr')!
    const placed = placeLayer(candidateAreas(base, 'flip-block', 'ltr'), rect(0, 300, 100, 20), { width: 100, height: 2000, margins: noMargins }, viewport)
    expect(placed.area).toEqual(base)
  })

  it('reads plain position-area fallbacks and skips @position-try names', () => {
    const base = parsePositionArea('self-block-end', 'ltr')!
    expect(candidateAreas(base, '--custom, top span-left, flip-start', 'ltr')).toEqual([base, { x: 'span-start', y: 'start' }])
  })
})

describe('anchor() and anchor-size() resolution', () => {
  const context = (property: string) => ({ property, direction: 'ltr' as const, viewport, anchorFor: (name: string | null) => (name === '--missing' ? null : rect(300, 100, 200, 32)) })

  it('resolves sizes and edges to pixels, keeping calc and the fallback', () => {
    expect(resolveAnchorFunctions('anchor-size(width)', context('min-width'))).toBe('200px')
    expect(resolveAnchorFunctions('calc(anchor-size(width) + 16px)', context('min-width'))).toBe('calc(200px + 16px)')
    expect(resolveAnchorFunctions('calc(-1 * anchor-size(height) - 8px)', context('margin-top'))).toBe('calc(-1 * 32px - 8px)')
    expect(resolveAnchorFunctions('anchor(top)', context('top'))).toBe('100px')
    expect(resolveAnchorFunctions('anchor(start)', context('left'))).toBe('300px')
    expect(resolveAnchorFunctions('anchor(top)', context('bottom'))).toBe('700px')
    expect(resolveAnchorFunctions('anchor-size(--missing height, 0px)', context('height'))).toBe('0px')
    expect(resolveAnchorFunctions('anchor(--missing top)', context('top'))).toBeNull()
  })

  it('leaves the kinds the browser supports alone', () => {
    expect(resolveAnchorFunctions('min(anchor-size(width), 100%)', context('min-width'), { anchor: true, size: false })).toBe('min(anchor-size(width), 100%)')
  })
})

describe('stylesheet declarations the browser dropped', () => {
  it('keeps single-class StyleX rules outside conditional at-rules', () => {
    const css = [
      '@layer priority2{.xrzjruh:not(#\\#):not(#\\#){min-width:anchor-size(width)}}',
      '.x1ks9poc:not(#\\#){min-width:anchor-size(width);min-width:min(anchor-size(width),calc(100% - var(--spacing-4)));color:red}',
      '@media (min-width: 600px){.xmedia{width:anchor-size(width)}}',
      '.xhover:hover{width:anchor-size(width)}',
      '.xplain{width:10px}',
    ].join('\n')
    const map = collectAnchorDeclarations(css)
    expect(Object.fromEntries(map)).toEqual({
      xrzjruh: [{ property: 'min-width', value: 'anchor-size(width)' }],
      x1ks9poc: [
        { property: 'min-width', value: 'anchor-size(width)' },
        { property: 'min-width', value: 'min(anchor-size(width),calc(100% - var(--spacing-4)))' },
      ],
    })
  })
})
