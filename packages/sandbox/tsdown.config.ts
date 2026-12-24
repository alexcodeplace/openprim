import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tsdownBase } from '@tooling/tsdown-config'
import { defineConfig } from 'tsdown'

const ENGINE = '@jitl/quickjs-wasmfile-release-sync/wasm'

/**
 * Puts the engine beside the adapters as `quickjs.wasm`. The tools of Cloudflare know a WebAssembly file only by an import that
 * ends with `.wasm`, and the package of the engine has no such address. The thread for Node reads the same file.
 */
const engineBesideCode = {
  name: 'openprim:engine-beside-code',
  renderChunk: (code: string) => {
    const own = code.replace(/(\bfrom\s*["'])@jitl\/quickjs-wasmfile-release-sync\/wasm(?=["'])/, '$1./quickjs.wasm')
    return own === code ? null : { code: own, map: null }
  },
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: Uint8Array }): void }) {
    this.emitFile({ type: 'asset', fileName: 'adapters/quickjs.wasm', source: readFileSync(createRequire(import.meta.url).resolve(ENGINE)) })
  },
}

export default defineConfig({
  ...tsdownBase({
    entry: ['src/index.ts', 'src/quickjs.ts', 'src/adapters/node.ts', 'src/adapters/node-thread.ts', 'src/adapters/cloudflare.ts'],
    neverBundle: ['@jitl/quickjs-wasmfile-release-sync', ENGINE, 'quickjs-emscripten-core', 'cloudflare:workers'],
  }),
  plugins: [engineBesideCode],
})
