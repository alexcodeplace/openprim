import type { Actor } from '@openprim/util/actor'
import type { Auth } from './create-auth.js'
import type { AuthRequest, Principal } from './types.js'

/** What `dbApiKeys` of `@openprim/auth/api-keys` gives you. */
export type KeyLookup = {
  verify(key: string): Promise<{ id: string; owner: string; capabilities: string[] } | null>
}

/**
 * The program that has this API key, as every package takes it: `{ userId: 'key:…', tenantId, capabilities }`. `tenantId` is the owner of the
 * key, so this is for keys that belong to a customer or team. Null when the key is wrong, revoked or too old.
 */
export async function keyActor(keys: KeyLookup, key: string): Promise<Actor | null> {
  const found = await keys.verify(key)
  return found && { userId: `key:${found.id}`, tenantId: found.owner, capabilities: found.capabilities }
}

export type RequestActorOptions = {
  /** From `createCustomAuth`, `createBetterAuth` or `createAuth`. */
  auth: Pick<Auth, 'getSession'>
  /** From `dbApiKeys`. */
  keys: KeyLookup
  /**
   * What a signed-in user may do here, such as `(user) => teams.actor(teamId, user.userId)`. Without it, they may do what their roles in
   * `createAuth` say.
   */
  user?(user: Principal): Actor | null | Promise<Actor | null>
}

function withoutCookies({ method, headers: given }: AuthRequest): AuthRequest {
  const headers = new Headers(given)
  headers.delete('cookie')
  return { method, headers }
}

/**
 * Who sent a request: somebody with a session, or a program with an API key in `Authorization: Bearer <key>`. Null for nobody.
 *
 * A key counts alone. When it does not work, the answer is null, whatever cookies the request has. `answer` gets the cookies of a renewed
 * session, so send it to the browser, also with an error.
 */
export async function requestActor(request: AuthRequest, answer: Headers, { auth, keys, user }: RequestActorOptions): Promise<Actor | null> {
  const bearer = /^Bearer +(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '')?.[1]
  const program = bearer ? await keyActor(keys, bearer) : null
  if (program) return program
  // Another `Bearer` can be a key of `auth.keys` or a session token. Never the cookies: Better Auth looks only at them.
  const signedIn = await auth.getSession(bearer ? withoutCookies(request) : request, answer)
  return signedIn && user ? user(signedIn) : signedIn
}
