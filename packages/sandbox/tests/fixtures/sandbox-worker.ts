/// <reference types="@cloudflare/workers-types" />
import type { SandboxObject } from '../../src/adapters/cloudflare.js'

/** The Worker that vitest.cloudflare.config.ts runs, as the README says to write it. */
export { SandboxObject } from '../../src/adapters/cloudflare.js'

declare global {
  namespace Cloudflare {
    interface Env {
      SANDBOX: DurableObjectNamespace<SandboxObject>
    }
  }
}

export default {
  fetch: () => new Response(null, { status: 404 }),
}
