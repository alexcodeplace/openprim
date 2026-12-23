import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  TOKEN_SPACES,
  TOKEN_SHADOWS,
  TOKEN_MOTION_DURATIONS,
  TOKEN_MOTION_EASES,
  TOKEN_FOCUS_RING,
  TOKEN_OPACITIES,
  TOKEN_SIZES,
  TOKEN_Z_INDEXES,
  TOKEN_LEADING,
  TOKEN_TRACKING,
  TOKEN_FONT_FAMILIES,
  TOKEN_MEASURES,
  TOKEN_TEXT_FLUID,
} from './tokens'

const base = readFileSync(new URL('./base.css', import.meta.url), 'utf8')
const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8')

describe('ui-tokens non-color scales', () => {
  it('defines the space tokens that the layout components use', () => {
    for (const step of TOKEN_SPACES) {
      expect(base).toContain(`--openprim-space-${step}: ${step === 0 ? '0px' : `${step / 4}rem`};`)
    }
  })

  it('defines shadow tokens in base.css', () => {
    for (const scale of TOKEN_SHADOWS) {
      expect(base).toContain(`--openprim-shadow-${scale}:`)
    }
  })

  it('maps shadow tokens to Tailwind theme variables', () => {
    for (const scale of TOKEN_SHADOWS) {
      expect(css).toContain(`--shadow-${scale}: var(--openprim-shadow-${scale});`)
    }
  })

  it('defines motion tokens in base.css', () => {
    for (const scale of TOKEN_MOTION_DURATIONS) {
      expect(base).toContain(`--openprim-duration-${scale}:`)
    }
    for (const scale of TOKEN_MOTION_EASES) {
      expect(base).toContain(`--openprim-ease-${scale}:`)
    }
  })

  it('maps motion tokens to Tailwind theme variables', () => {
    for (const scale of TOKEN_MOTION_DURATIONS) {
      expect(css).toContain(`--duration-${scale}: var(--openprim-duration-${scale});`)
    }
    for (const scale of TOKEN_MOTION_EASES) {
      expect(css).toContain(`--ease-${scale}: var(--openprim-ease-${scale});`)
    }
  })

  it('defines focus-ring tokens in base.css', () => {
    for (const scale of TOKEN_FOCUS_RING) {
      expect(base).toContain(`--openprim-focus-ring-${scale}:`)
    }
  })

  it('maps focus-ring tokens to Tailwind theme variables', () => {
    expect(css).toContain('--ring-width: var(--openprim-focus-ring-width);')
    expect(css).toContain('--ring-offset-width: var(--openprim-focus-ring-offset);')
    expect(css).toContain('--ring-color: var(--openprim-focus-ring-color);')
  })

  it('defines opacity tokens in base.css', () => {
    for (const scale of TOKEN_OPACITIES) {
      expect(base).toContain(`--openprim-opacity-${scale}:`)
    }
  })

  it('maps opacity tokens to Tailwind theme variables', () => {
    for (const scale of TOKEN_OPACITIES) {
      expect(css).toContain(`--opacity-${scale}: var(--openprim-opacity-${scale});`)
    }
  })

  it('defines sizing tokens in base.css', () => {
    for (const scale of TOKEN_SIZES) {
      expect(base).toContain(`--openprim-size-${scale}:`)
    }
    expect(base).toContain('--openprim-touch-min:')
  })

  it('maps sizing tokens to Tailwind theme variables', () => {
    expect(css).toContain('--size-control-sm: var(--openprim-size-control-sm);')
    expect(css).toContain('--size-control-md: var(--openprim-size-control-md);')
    expect(css).toContain('--size-control-lg: var(--openprim-size-control-lg);')
    expect(css).toContain('--touch-min: var(--openprim-touch-min);')
  })

  it('defines z-index tokens in base.css', () => {
    for (const scale of TOKEN_Z_INDEXES) {
      expect(base).toContain(`--openprim-z-${scale}:`)
    }
  })

  it('maps z-index tokens to Tailwind theme variables', () => {
    for (const scale of TOKEN_Z_INDEXES) {
      expect(css).toContain(`--z-${scale}: var(--openprim-z-${scale});`)
    }
  })

  it('defines typography tokens in base.css', () => {
    for (const scale of TOKEN_LEADING) {
      expect(base).toContain(`--openprim-leading-${scale}:`)
    }
    for (const scale of TOKEN_TRACKING) {
      expect(base).toContain(`--openprim-tracking-${scale}:`)
    }
    for (const scale of TOKEN_FONT_FAMILIES) {
      expect(base).toContain(`--openprim-font-family-${scale}:`)
    }
    expect(base).toContain('--openprim-underline-offset:')
    for (const scale of TOKEN_MEASURES) {
      expect(base).toContain(`--openprim-${scale}:`)
    }
    for (const scale of TOKEN_TEXT_FLUID) {
      expect(base).toContain(`--openprim-text-fluid-${scale}:`)
    }
  })

  it('maps typography tokens to Tailwind theme variables', () => {
    for (const scale of TOKEN_LEADING) {
      expect(css).toContain(`--leading-${scale}: var(--openprim-leading-${scale});`)
    }
    for (const scale of TOKEN_TRACKING) {
      expect(css).toContain(`--tracking-${scale}: var(--openprim-tracking-${scale});`)
    }
    for (const scale of TOKEN_FONT_FAMILIES) {
      expect(css).toContain(`--font-${scale}: var(--openprim-font-family-${scale});`)
    }
    expect(css).toContain('--underline-offset: var(--openprim-underline-offset);')
    for (const scale of TOKEN_MEASURES) {
      expect(css).toContain(`--${scale}: var(--openprim-${scale});`)
    }
    for (const scale of TOKEN_TEXT_FLUID) {
      expect(css).toContain(`--text-fluid-${scale}: var(--openprim-text-fluid-${scale});`)
    }
  })
})
