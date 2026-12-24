import type { Principal, SignInCredentials } from '@openprim/auth'

/** Without a password when your server sends a link first, as `handleAuth` does. */
export type SignUpInput = { email: string; password?: string }

/** How the hooks reach your server. `httpAuth` is one that is ready, for `handleAuth`. Leave out what your site does not offer. */
export interface AuthClient {
  getCurrentUser(): Promise<Principal | null>
  signIn(creds: SignInCredentials): Promise<Principal>
  signOut(): Promise<void>
  /** Null when nobody is signed in yet, because they have to open the link in an email first. */
  signUp?(input: SignUpInput): Promise<Principal | null>
  requestPasswordReset?(email: string): Promise<void>
  resetPassword?(token: string, newPassword: string): Promise<void>
}

/** For what a client can leave out. */
export function offered<Call>(call: Call | undefined, name: string): Call {
  if (!call) throw new Error(`this AuthClient has no ${name}`)
  return call
}
