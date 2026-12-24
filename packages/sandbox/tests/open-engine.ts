import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { quickJsEngine } from '../src/quickjs.js'

const engineFile = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')

export const loadModule = () => WebAssembly.compile(readFileSync(engineFile))

/** The engine in the test itself, without a thread or a Durable Object around it. */
export function openEngine(prelude?: string) {
  let started = 0
  const sandbox = quickJsEngine({
    prelude,
    loadModule: () => {
      started += 1
      return loadModule()
    },
  })
  return { sandbox, started: () => started }
}
