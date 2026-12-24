import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from '@tailwindcss/node'
import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const app = () => compile("@import 'tailwindcss';\n@import './styles.css';", { base: root, onDependency: () => {} })

describe('styles.css', () => {
  it('brings the colors and their names, and tells Tailwind where the components are', async () => {
    const compiler = await app()
    const css = compiler.build(['bg-surface'])
    expect(css).toMatch(/\.bg-surface\s*\{\s*background-color: var\(--openprim-color-surface\)/)
    expect(css).toContain('--openprim-color-accent: #3e63dd')
    expect(css).toContain('--openprim-accent-9: var(--openprim-color-accent)')
    expect(compiler.sources.map((source) => `${source.base}/${source.pattern}`)).toContainEqual(expect.stringMatching(/ui-primitives\/+(\.\/)?dist\/\*\*\/\*\.js$/))
  })

  it('gives the classes of the components no weight, so a class of the app wins', async () => {
    const css = (await app()).build(['ui:px-4', 'hover:ui:bg-surface', 'px-8'])
    expect(css).toMatch(/\.px-8\s*\{/)
    // The whole selector is in `:where`, also the part for the mouse.
    expect(css).toMatch(/\.ui\\:px-4\s*\{\s*:where\(&\)/)
    expect(css).toMatch(/\.hover\\:ui\\:bg-surface\s*\{\s*&:hover\s*\{[\s\S]*?:where\(&\)/)
  })
})
