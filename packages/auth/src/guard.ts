import { isSameOrigin } from '@openprim/util/csrf'
import { InvalidSessionError, RoleDeniedError, SessionCheckError, WrongOriginError } from './errors.js'
import { createRoles, type Roles } from './roles.js'
import type { AuthRequest, Principal, SessionUser } from './types.js'

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** What is the same with every engine: where a request comes from, and what a user may do. */
export function createGuard(origins: readonly string[], list: Roles, getRoles?: (userId: string) => Promise<readonly string[]>) {
  const roles = createRoles(list)

  function assertOrigin(request: AuthRequest): void {
    if (!isSameOrigin(request.headers, origins)) throw new WrongOriginError()
  }

  return {
    roles,
    assertOrigin,

    /** For a request that a browser signs in by itself. A WebSocket opens with a GET, and then it can change things. */
    assertSafe(request: AuthRequest): void {
      if (!READS.has(request.method.toUpperCase()) || request.headers.has('upgrade')) assertOrigin(request)
    },

    async principalOf({ userId, sessionId, tenantId, roles: own }: SessionUser): Promise<Principal> {
      const held = getRoles ? await getRoles(userId) : own
      return {
        userId, sessionId, roles: roles.rolesOf(held), capabilities: roles.capabilitiesOf(held),
        ...(tenantId === undefined ? {} : { tenantId }),
      }
    },

    /** `require`, on top of the `getSession` of an engine. */
    requireRole: (getSession: (request: AuthRequest, answer: Headers) => Promise<Principal | null>) =>
      async (request: AuthRequest, role: string, answer: Headers): Promise<Principal> => {
        if (!roles.has(role)) throw new TypeError(`${JSON.stringify(role)} is not one of your roles`)
        const user = await getSession(request, answer)
        if (!user) throw new InvalidSessionError('nobody is signed in', 'missing_principal')
        if (!user.roles.includes(role)) throw new RoleDeniedError(role)
        return user
      },
  }
}

/** Errors that say something to the visitor. Everything else means that the question could not be answered. */
const ANSWERS = new Set<unknown>(['RateLimitedError', 'SessionCheckError'])

export async function ask<T>(question: () => Promise<T | null>): Promise<T | null> {
  try {
    return await question()
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined
    if (name === 'InvalidSessionError') return null // an engine may say it this way, too
    if (ANSWERS.has(name)) throw error
    throw new SessionCheckError({ cause: error })
  }
}

export function addCookies(answer: Headers, cookies: readonly string[]): void {
  if (cookies.length === 0) return
  for (const cookie of cookies) answer.append('set-cookie', cookie)
  // Somebody else must never get these cookies from a cache, also when the page itself may be kept.
  if (!/\b(?:private|no-store)\b/i.test(answer.get('cache-control') ?? '')) answer.set('cache-control', 'private, no-store')
  for (const name of [...answer.keys()]) if (/(?:^|-)cdn-cache-control$|^surrogate-control$/.test(name)) answer.delete(name)
}
