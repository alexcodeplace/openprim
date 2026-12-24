import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const dist = new URL('../dist/', import.meta.url)

/** What a built file imports, by itself or through another file of the build. */
function importsOf(name: string): string[] {
  const seen = new Set<string>()
  const read = (file: URL): string[] => {
    if (seen.has(file.href)) return []
    seen.add(file.href)
    const imported = [...readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)].map(([, address = '']) => address)
    return imported.flatMap((address) => (/^\.\.?\/.*\.js$/.test(address) ? read(new URL(address, file)) : [address]))
  }
  return read(new URL(name, dist))
}

describe('the built package', () => {
  it('needs the engine only where the engine runs', () => {
    expect(importsOf('index.js')).toEqual([])
    expect(importsOf('adapters/node.js').filter((name) => !name.startsWith('node:'))).toEqual([])
    expect(importsOf('quickjs.js')).toContain('quickjs-emscripten-core')
    expect(importsOf('adapters/node-thread.js')).toContain('quickjs-emscripten-core')
  })

  // The tools of Cloudflare know a WebAssembly file only by such an import. The runtime for tests is not so strict.
  it('imports the engine on Cloudflare from a file that ends with .wasm', () => {
    const imported = importsOf('adapters/cloudflare.js')
    expect(imported).toContain('./quickjs.wasm')
    expect(imported).not.toContain('@jitl/quickjs-wasmfile-release-sync/wasm')
  })

  it('has the engine of the pinned package', () => {
    const original = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
    expect(readFileSync(new URL('adapters/quickjs.wasm', dist), 'base64') === readFileSync(original, 'base64')).toBe(true)
  })
})
