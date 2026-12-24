/**
 * Sign-in with email and password. A new account and a forgotten password go through a link by email, because until somebody opens it, nobody
 * knows whose address it is. In React, `httpAuth('/api/auth')` of `@openprim/auth-react` speaks to `route`.
 */
import { createCustomAuth } from '@openprim/auth/engine-custom'
import { handleAuth } from '@openprim/auth/http'
import { dbLinks } from '@openprim/auth/links'
import { dbRateLimit } from '@openprim/db/rate-limit'
import { limitVisitors } from '@openprim/util/rate-limit'
import type { StorefrontMailer } from './mail.js'
import type { Shop } from './shop.js'

export const ORIGIN = 'https://shop.example'

export type SignInOptions = {
  mail: StorefrontMailer['mail']
  /** Two secrets of your own, each from `openssl rand -hex 32`. */
  secrets: { jwt: string; pepper: string }
  /** On Workers, `(work) => context.waitUntil(work)`. On a server of your own, `() => {}`. */
  background(work: Promise<void>): void
}

export function createSignIn({ db }: Pick<Shop, 'db'>, { mail, secrets, background }: SignInOptions) {
  const limit = (name: string, attempts: number) => dbRateLimit(db, { name, limit: attempts, seconds: 600 })
  /** From a header that your host sets. */
  const address = (request: { headers: Headers }) => request.headers.get('cf-connecting-ip')

  const auth = createCustomAuth({
    db,
    origin: ORIGIN,
    // Everybody with an account may buy. Staff see all orders.
    roles: { user: [], staff: ['orders.manage'] },
    jwtSecrets: [secrets.jwt],
    pepper: secrets.pepper,
    rateLimit: limit('sign-in', 10),
    visitorLimit: limitVisitors(limit('sign-in-visitors', 100), address),
  })
  const links = dbLinks(db)

  async function sendLink(email: string): Promise<void> {
    const user = await auth.getUser({ email })
    if (user?.status !== 'active') return
    const secret = await links.issue(db, { purpose: 'password', userId: user.userId, minutes: 60 })
    await mail.send({
      from: 'hello@shop.example', to: email, subject: 'Your password', text: `Choose your password here: ${ORIGIN}/password#token=${secret}`,
    })
  }

  const route = (request: Request): Promise<Response> => handleAuth(request, {
    auth,
    origin: ORIGIN,
    async signUp(email) {
      // Without a password, so nobody can sign in before the link was opened.
      if (!(await auth.getUser({ email }))) await auth.createUser({ email })
      await sendLink(email)
    },
    requestPasswordReset: sendLink,
    async resetPassword(token, password) {
      const userId = await links.use(db, { purpose: 'password', secret: token })
      if (userId) await auth.setPassword(userId, password)
      return userId !== null
    },
    background,
    rateLimit: limit('emails', 3),
    visitorLimit: limitVisitors(limit('email-visitors', 20), address),
  })
  return { auth, route }
}

export type SignIn = ReturnType<typeof createSignIn>
