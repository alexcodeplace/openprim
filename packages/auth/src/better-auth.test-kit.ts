import type { BetterAuth } from './engine-better-auth.js'
import type { SignInCredentials } from './types.js'

/** Somebody with a browser: each call sends the session cookie that you give it, and `signIn` hands you a new one. */
export function visitorOf(auth: BetterAuth, { baseURL, cookiePrefix = 'platform' }: { baseURL: string; cookiePrefix?: string }) {
  const cookie = `${baseURL.startsWith('https:') ? '__Secure-' : ''}${cookiePrefix}.session_token`
  const request = (method: string, session?: string) => ({
    method, headers: new Headers({ origin: new URL(baseURL).origin, ...(session === undefined ? {} : { cookie: `${cookie}=${session}` }) }),
  })
  return {
    request,
    createUser: auth.createUser,
    endSessions: auth.endSessions,
    async signIn(credentials: SignInCredentials) {
      const answer = new Headers()
      const principal = await auth.signIn(request('POST'), credentials, answer)
      const set = answer.getSetCookie().find((each) => each.startsWith(`${cookie}=`))!
      return { principal, session: set.slice(cookie.length + 1).split(';')[0]! }
    },
    getSession: (session: string, answer = new Headers()) => auth.getSession(request('GET', session), answer),
    signOut: (session: string, answer = new Headers()) => auth.signOut(request('POST', session), answer),
  }
}
