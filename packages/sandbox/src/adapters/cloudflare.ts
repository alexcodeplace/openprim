/// <reference path="./cloudflare-modules.d.ts" />
import { DurableObject } from 'cloudflare:workers'
import engine from '@jitl/quickjs-wasmfile-release-sync/wasm'
import { createEngine } from '../engine.js'
import type { TextHost, TextJob, TextResult } from '../text.js'

export { objectSandbox, type ObjectSandboxOptions, type SandboxNamespace } from './object-sandbox.js'

/**
 * One object for each place. It stores nothing, and only its binding reaches it: it answers no request from outside. Export it
 * from your Worker, and call it through `objectSandbox`.
 */
export class SandboxObject extends DurableObject {
  readonly #run = createEngine(async () => engine)

  /** `host` stays in the request that asks. Every call of the code goes back there and is checked there. */
  run(job: TextJob, host: TextHost): Promise<TextResult> {
    return this.#run(job, host)
  }
}
