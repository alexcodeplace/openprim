import type { Principal } from '@openprim/auth'
import type { AuthClient } from './client.js'
import { AuthClientError } from './errors.js'

export type HttpAuthOptions = {
  /** What the visitor reads when no answer came, for example without a connection. What `handleAuth` refuses, it says in its own words. */
  noAnswer?: string
}

/** The client for `handleAuth` of `@openprim/auth/http` at this address. The browser keeps the session in cookies that no script can read. */
export function httpAuth(url: string, { noAnswer = 'There was no answer. Please check your connection and try again.' }: HttpAuthOptions = {}): Required<AuthClient> {
  /** `expected` is what `handleAuth` answers when it did it. Another page that answers here, such as your start page, has not. */
  async function ask(expected: 200 | 202 | 204, method: 'GET' | 'POST' | 'DELETE', body?: Record<string, string>): Promise<Response> {
    let response: Response
    try {
      response = await fetch(url, {
        method, credentials: 'same-origin',
        ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      })
    } catch {
      throw new AuthClientError(noAnswer, 'NO_ANSWER')
    }
    if (response.status === expected) return response
    const { code, message, fields } = ((await response.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown; fields?: unknown } } | null)?.error ?? {}
    throw new AuthClientError(
      typeof message === 'string' ? message : `The server answered with ${response.status}`,
      typeof code === 'string' ? code : undefined,
      Array.isArray(fields) ? fields as AuthClientError['fields'] : undefined,
    )
  }
  const userOf = async (response: Response): Promise<Principal | null> => {
    const answer: unknown = await response.json().catch(() => undefined)
    if (typeof answer !== 'object' || answer === null || !('user' in answer)) throw new AuthClientError('The server gave an answer that is not from handleAuth')
    return answer.user as Principal | null
  }

  return {
    getCurrentUser: async () => userOf(await ask(200, 'GET')),
    async signIn({ email, password }) {
      const user = await userOf(await ask(200, 'POST', { action: 'sign-in', email, password }))
      if (!user) throw new AuthClientError('The server signed nobody in')
      return user
    },
    async signOut() { await ask(204, 'DELETE') },
    async signUp({ email, password }) {
      // They choose it behind the link. One that somebody typed here must not be lost without a word.
      if (password !== undefined) throw new TypeError('httpAuth signs up with an email only, and the password is chosen behind the link')
      await ask(202, 'POST', { action: 'sign-up', email })
      return null
    },
    async requestPasswordReset(email) { await ask(202, 'POST', { action: 'request-password-reset', email }) },
    async resetPassword(token, password) { await ask(204, 'POST', { action: 'reset-password', token, password }) },
  }
}
