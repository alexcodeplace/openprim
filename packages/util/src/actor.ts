/** Who does something, the same in every package. `auth.require` gives you one. */
export interface Actor {
  userId: string
  /** What they may do, such as `orders.manage`: a list or a set. */
  capabilities: readonly string[] | ReadonlySet<string>
  /** The customer or team that they act for. */
  tenantId?: string
}

/** Text from a browser, a database or a key can't hold a symbol, so nobody can call themselves the system. */
const SYSTEM = /* @__PURE__ */ Symbol.for('@openprim/util.system')

/**
 * Your own code when nobody is signed in, such as a webhook or a timer. It may do everything. For one customer or team:
 * `{ ...system, tenantId }`.
 */
export const system: Actor = /* @__PURE__ */ Object.freeze({ userId: 'system', capabilities: /* @__PURE__ */ Object.freeze([]), [SYSTEM]: true })

/** Whether somebody may do this. */
export function can(actor: Actor, capability: string): boolean {
  if ((actor as { [SYSTEM]?: unknown })[SYSTEM] === true) return true
  // A text has `includes` too, and would give a right for a part of its name. So anything but a list gives none.
  const held: unknown = actor.capabilities
  return Array.isArray(held) ? held.includes(capability) : held instanceof Set && held.has(capability)
}

/** Throws `PermissionDeniedError` unless somebody may do this. */
export function assertCan(actor: Actor, capability: string): void {
  if (!can(actor, capability)) throw new PermissionDeniedError(capability)
}

export class PermissionDeniedError extends Error {
  get publicError() { return { code: 'PERMISSION_DENIED', status: 403 } }
  override readonly name = 'PermissionDeniedError'
  readonly code = 'PERMISSION_DENIED'

  constructor(readonly capability: string) {
    super(`not allowed without ${capability}`)
  }
}

/** Works across copies of this package. Use it, and not instanceof. */
export function isPermissionDeniedError(error: unknown): error is PermissionDeniedError {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'PERMISSION_DENIED'
}
