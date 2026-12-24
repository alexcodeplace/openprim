import type { PaletteSet, ColorTokens, ShapeTokens } from './types'
import { cssVarFor } from './css-var'

function decls(colors: ColorTokens, shape: ShapeTokens, mode: 'light' | 'dark'): string {
  const lines = Object.entries({ ...colors, ...shape }).map(([name, value]) => `  ${cssVarFor(name)}: ${value};`)
  return [...lines, `  color-scheme: ${mode};`].join('\n')
}

/**
 * The colors of your palettes as CSS, so a page has them before any script runs. `base.css` makes the shades from them.
 */
export function themeToCss(pkg: PaletteSet): string {
  const blocks: string[] = []
  for (const palette of pkg.palettes) {
    const base = `[data-theme="${pkg.id}"][data-palette="${palette.id}"]`
    const light = decls(palette.colors.light, pkg.shape.light, 'light')
    const dark = decls(palette.colors.dark, pkg.shape.dark, 'dark')
    // 1. explicit light
    blocks.push(`${base}[data-mode="light"] {\n${light}\n}`)
    // 2. explicit dark
    blocks.push(`${base}[data-mode="dark"] {\n${dark}\n}`)
    // 3. system: light as the un-wrapped default + dark under the media query (anti-FOUC, no JS)
    blocks.push(`${base}:not([data-mode]) {\n${light}\n}`)
    blocks.push(`@media (prefers-color-scheme: dark) {\n  ${base}:not([data-mode]) {\n${dark}\n  }\n}`)
  }
  return blocks.join('\n\n')
}
