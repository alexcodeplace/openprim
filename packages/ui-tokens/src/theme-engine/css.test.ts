import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { themeToCss } from './css'
import { makeValidPaletteSet } from './valid-theme.fixture'
import { defaultPaletteSet } from './resolve'

const baseCss = readFileSync(new URL('../base.css', import.meta.url), 'utf8')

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
})

describe('themeToCss with the shipped default palette', () => {
  const css = themeToCss(defaultPaletteSet)

  it('emits ramp alpha and contrast vars alongside semantic colors', () => {
    expect(css).toContain('--openprim-accent-a1:')
    expect(css).toContain('--openprim-accent-a12:')
    expect(css).toContain('--openprim-accent-contrast:')
    expect(css).toContain('--openprim-neutral-a1:')
    expect(css).toContain('--openprim-neutral-contrast:')
  })

  it('emits color-scheme per mode', () => {
    expect(css).toContain('color-scheme: light;')
    expect(css).toContain('color-scheme: dark;')
  })
})

describe('the accent of a palette', () => {
  const css = themeToCss(makeValidPaletteSet())
  const [light, dark] = ['light', 'dark'].map((mode) => css.split('\n\n').find((block) => block.includes(`[data-mode="${mode}"]`))!)

  it('is the color of the buttons, not the default indigo', () => {
    for (const block of [light!, dark!]) {
      expect(block).toContain('--openprim-accent-9: var(--openprim-color-accent);')
      expect(block).toContain('--openprim-accent-contrast: var(--openprim-color-accent-fg);')
      const shades = block.match(/--openprim-accent-a?\d+: .*/g)!
      expect(shades).toHaveLength(24)
      for (const shade of shades) expect(shade).toContain('var(--openprim-color-accent)')
    }
  })

  it('moves the hover away from the color of the label', () => {
    // A dark accent with a white label gets darker, a pale one with a black label gets paler.
    expect(light).toContain('--openprim-accent-10: color-mix(in oklab, var(--openprim-color-accent) 90%, var(--openprim-color-fg));')
    expect(dark).toContain('--openprim-accent-10: color-mix(in oklab, var(--openprim-color-accent) 90%, var(--openprim-color-fg));')
    const theme = makeValidPaletteSet()
    Object.assign(theme.palettes[0]!.colors.dark, { accent: '#3f7a5a', 'accent-fg': '#ffffff' })
    expect(themeToCss(theme).split('\n\n')[1]).toContain('--openprim-accent-10: color-mix(in oklab, var(--openprim-color-accent) 90%, var(--openprim-color-bg));')
  })

  it('takes less of the accent for text when it would be hard to read', () => {
    const textShare = (accent: string) => {
      const theme = makeValidPaletteSet()
      theme.palettes[0]!.colors.light.accent = accent
      return Number(/--openprim-accent-11: color-mix\(in oklab, var\(--openprim-color-accent\) (\d+)%/.exec(themeToCss(theme))![1])
    }
    expect(textShare('#1a3a8f')).toBe(80)
    expect(textShare('#ff4433')).toBe(75)
  })

  it('keeps the default shades for the default accent', () => {
    const standard = themeToCss(defaultPaletteSet)
    expect(standard).toContain('--openprim-accent-9: #3e63dd;')
    expect(standard).toContain('--openprim-accent-10: #3358d4;')
    expect(standard).not.toContain('color-mix')
  })

  it('writes four blocks for a palette, with an empty line between them', () => {
    // Apps split the CSS there to pick the blocks they need.
    expect(css.split('\n\n')).toHaveLength(4)
  })
})

describe('base.css shipped defaults', () => {
  it('ships dark as the root default color-scheme and background', () => {
    expect(baseCss).toContain('color-scheme: dark;')
    expect(baseCss).toContain('--openprim-color-bg: #111113;')
    expect(baseCss).toContain('--openprim-color-fg: #edeef0;')
  })
})
