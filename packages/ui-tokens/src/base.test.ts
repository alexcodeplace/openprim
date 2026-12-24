import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateContrastTokens } from './theme-engine'
import type { ColorTokens } from './theme-engine'
import { TOKEN_COLORS } from './tokens'

const css = readFileSync(new URL('./base.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The variables of the first block with this selector that sets a color. */
function block(selector: string): Record<string, string> {
  const blocks = css.split(`${selector} {`).slice(1).map((rest) => rest.slice(0, rest.indexOf('}')))
  const colors = blocks.find((text) => text.includes('--openprim-color-bg:'))!
  return Object.fromEntries([...colors.matchAll(/--openprim-([\w-]+): (.*);/g)].map(([, name, value]) => [name!, value!]))
}
const dark = block(':where(:root)')
const light = block(":where(:root[data-mode='light'])")
const colorsOf = (variables: Record<string, string>) =>
  Object.fromEntries(TOKEN_COLORS.map((name) => [name, variables[`color-${name}`]])) as unknown as ColorTokens

describe('base.css', () => {
  it.each([['dark', dark], ['light', light]] as const)('has all colors for %s, easy to read together', (_mode, variables) => {
    expect(validateContrastTokens(colorsOf(variables))).toEqual({ pass: true, failures: [] })
  })

  it('has the same light colors for a page that says so and for a light system', () => {
    expect(block(':where(:root:not([data-mode]))')).toEqual(light)
  })

  it('makes twelve shades of every color, on the page and in every theme', () => {
    const shades = css.slice(css.indexOf(':where(:root, [data-theme]) {'))
    for (const name of ['neutral', 'accent', 'success', 'warning', 'danger', 'info']) {
      for (let step = 1; step <= 12; step++) for (const kind of ['', 'a']) expect(shades).toMatch(new RegExp(`--openprim-${name}-${kind}${step}: .*var\\(--openprim-`))
      expect(shades).toContain(`--openprim-${name}-contrast: var(--openprim-color-`)
    }
  })

  it('lets every rule of an app win', () => {
    const selectors = [...css.matchAll(/^\s*([^\s@}][^{};]*)\{/gm)].map(([, selector]) => selector!.trim())
    expect(selectors.length).toBeGreaterThan(4)
    for (const selector of selectors) expect(selector).toMatch(/^:where\(.*\)$/)
  })

  it('has softer shadows on a light page, after the ones for a dark page', () => {
    expect(css.indexOf('rgb(0 0 0 / 0.42)')).toBeLessThan(css.indexOf("data-mode='light'"))
    expect(light['shadow-md']).toContain('0.14')
  })
})
