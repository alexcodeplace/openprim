import { describe, it, expect } from 'vitest'
import { themeToCss } from './css'
import { makeValidPaletteSet } from './valid-theme.fixture'

describe('themeToCss', () => {
  const css = themeToCss(makeValidPaletteSet())

  it('emits palette-scoped explicit light + dark selector groups', () => {
    expect(css).toContain('[data-theme="fixture-theme"][data-palette="fixture-palette"][data-mode="light"]')
    expect(css).toContain('[data-theme="fixture-theme"][data-palette="fixture-palette"][data-mode="dark"]')
  })
  it('emits the system group with a prefers-color-scheme:dark block (anti-FOUC)', () => {
    expect(css).toContain('[data-theme="fixture-theme"][data-palette="fixture-palette"]:not([data-mode])')
    expect(css).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)/)
  })
  it('emits color custom props via the shared cssVarFor mapping', () => {
    expect(css).toContain('--openprim-color-bg: #ffffff')        // light default
    expect(css).toContain('--openprim-color-bg: #121212')        // dark
  })
  it('emits shape custom props', () => {
    expect(css).toContain('--openprim-radius-sm: 0.125rem')
    expect(css).toContain('--openprim-font-weight-bold: 700')
  })
  it('the system group default (un-wrapped) carries LIGHT props, the @media carries DARK', () => {
    const sysIdx = css.indexOf(':not([data-mode])')
    const mediaIdx = css.indexOf('@media', sysIdx)
    expect(sysIdx).toBeGreaterThan(-1)
    expect(mediaIdx).toBeGreaterThan(sysIdx)
    // light bg appears in the un-wrapped default block (before the @media)
    expect(css.slice(sysIdx, mediaIdx)).toContain('--openprim-color-bg: #ffffff')
    // dark bg appears inside the @media block
    expect(css.slice(mediaIdx)).toContain('--openprim-color-bg: #121212')
  })

  it('sets color-scheme, and leaves the shades to base.css', () => {
    expect(css).toContain('color-scheme: light;')
    expect(css).toContain('color-scheme: dark;')
    expect(css).not.toMatch(/--openprim-(neutral|accent|success|warning|danger|info)-/)
  })
  it('writes four blocks for a palette, with an empty line between them', () => {
    // Apps split the CSS there to pick the blocks they need.
    expect(css.split('\n\n')).toHaveLength(4)
  })
})
