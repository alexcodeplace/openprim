import type { SandboxHost, SandboxJob, SandboxLimits } from '../src/index.js'

export const MB = 1024 * 1024
export const LIMITS: SandboxLimits = { steps: 100, memoryBytes: 8 * MB, calls: 20, timeMs: 8_000 }

export interface Trial extends Partial<Omit<SandboxJob, 'limits'>> {
  readonly limits?: Partial<SandboxLimits>
  readonly call?: SandboxHost['call']
}

let last = 0

/** A job for `code`, a whole module, and the side of the app. */
export function trial(code: string, { limits, call = async () => null, ...job }: Trial = {}): [SandboxJob, SandboxHost] {
  last += 1
  return [
    { place: 'shop-1 trial', digest: `digest-${last}`, name: 'go', input: null, ...job, limits: { ...LIMITS, ...limits } },
    { code: async () => code, call },
  ]
}

/** Code whose function `go` has this body. It can use `input` and `host`. */
export const source = (body: string, before = '') => `${before}\nexport default { async go(input, host) { ${body} } };`

export const never = () => new Promise<never>(() => {})
