import { createAuth, type AuthRequest, type Roles, type SessionUser } from '@openprim/auth'

/**
 * Who sent a request, for the examples: a key in the `Authorization` header belongs to one of `users`. An app takes `createCustomAuth`,
 * which has the same calls and a database behind them.
 */
export function createExampleAuth<const R extends Roles>(roles: R, users: Readonly<Record<string, SessionUser>>) {
  const outside = async (): Promise<never> => {
    throw new Error('the examples only check who sent a request')
  }
  return createAuth(
    { verifySession: async (key) => users[key] ?? null, signIn: outside, refresh: outside, signOut: outside },
    { origin: 'https://example.test', roles },
  )
}

export function bearer(key: string): AuthRequest {
  return { method: 'POST', headers: new Headers({ authorization: `Bearer ${key}` }) }
}

/** A request from somebody who is not signed in. */
export const stranger: AuthRequest = { method: 'POST', headers: new Headers() }
