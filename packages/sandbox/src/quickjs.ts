import { createEngine } from './engine.js'
import type { SandboxRunner } from './index.js'
import { limitPlaces, MAX_PLACES } from './places.js'
import { textRunner } from './text.js'

export interface QuickJsEngineOptions {
  /** The compiled engine: the file `@jitl/quickjs-wasmfile-release-sync/wasm`. Asked again whenever an engine starts, so keep it. */
  readonly loadModule: () => Promise<WebAssembly.Module>
  /** The source of a function that takes `host` and returns what the code gets instead. */
  readonly prelude?: string
  /** How many places have an engine at once, 8 without it. Each takes up to 48 MB. More of them wait, and then get `busy`. */
  readonly maxPlaces?: number
}

/**
 * The engines alone, in the thread that calls. Nothing outside can end them: some code can't be interrupted, and then this
 * process hangs. So it is for tests and for hosts of your own.
 */
export function quickJsEngine({ loadModule, prelude, maxPlaces = MAX_PLACES }: QuickJsEngineOptions): SandboxRunner {
  return textRunner(limitPlaces(maxPlaces, (forget) => ({
    run: createEngine(loadModule),
    close: () => forget(Promise.resolve()),
  })), prelude)
}
