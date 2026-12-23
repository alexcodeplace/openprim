import { contrastRatio, parseHex } from './color'
import { type Oklch, oklchToHex, srgbToOklch } from './oklch'
import { DEFAULT_RAMPS, type Ramp } from './ramps'
import type { ColorTokens } from './types'

/** How much of the accent is in the shades 1 to 8, from a page background to a strong border. */
const TINTS = [2, 5, 12, 18, 24, 32, 42, 58] as const

/** What the browser makes of `color-mix(in oklab, a share%, b)`. */
function mixed(a: string, share: number, b: string): string | null {
  const [x, y] = [srgbToOklch(a), srgbToOklch(b)]
  if (!x || !y) return null
  const part = (of: (c: Oklch) => number) => (of(x) * share + of(y) * (100 - share)) / 100
  const [green, yellow] = [part((c) => c.C * Math.cos((c.H * Math.PI) / 180)), part((c) => c.C * Math.sin((c.H * Math.PI) / 180))]
  return oklchToHex(part((c) => c.L), Math.hypot(green, yellow), (Math.atan2(yellow, green) * 180) / Math.PI)
}

/** 0 for a color that isn't hex, so it never counts as readable. */
function contrast(a: string | null, b: string | null): number {
  const [x, y] = [a && parseHex(a), b && parseHex(b)]
  return x && y ? contrastRatio(x, y) : 0
}

/**
 * The accent shades of a palette. With the default accent they are the default ones. Any other accent is mixed with the
 * palette's own colors, so buttons, tabs and lists take it. The mix stays in the CSS, and follows a later change of the accent.
 */
export function accentRamp(colors: ColorTokens, mode: 'light' | 'dark'): Ramp {
  const standard = DEFAULT_RAMPS.accent[mode]
  if (colors.accent === standard.steps[8] && colors['accent-fg'] === standard.contrast) return standard

  const mix = (share: number, other: string) => `color-mix(in oklab, var(--openprim-color-accent) ${share}%, ${other})`
  // The hover of a button moves away from the color of its label.
  const away = contrast(colors['accent-fg'], colors.bg) > contrast(colors['accent-fg'], colors.fg) ? 'bg' : 'fg'
  // Shade 11 is text on the shades 3 to 5. It takes as much of the accent as stays readable there.
  const behind = mixed(colors.accent, TINTS[4], colors.surface)
  let share = 80
  while (behind && share > 0 && contrast(mixed(colors.accent, share, colors.fg), behind) < 4.5) share -= 5
  const strong = ['var(--openprim-color-accent)', mix(90, `var(--openprim-color-${away})`), mix(share, 'var(--openprim-color-fg)'), mix(25, 'var(--openprim-color-fg)')]
  return {
    steps: [...TINTS.map((tint) => mix(tint, 'var(--openprim-color-surface)')), ...strong],
    alpha: [...TINTS.map((tint) => mix(tint, 'transparent')), ...strong],
    contrast: 'var(--openprim-color-accent-fg)',
  }
}
