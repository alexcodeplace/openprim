import { createBetterAuthWith, type BetterAuth, type BetterAuthConfig, betterAuthSchema } from './engine-better-auth.internal.js'
import type { Roles } from './roles.js'

export {
  platformAccounts, baSession, baAccount, baVerification, baJwks, betterAuthSchema,
} from './engine-better-auth.internal.js'
export type {
  BetterAuth, BetterAuthConfig, BetterAuthGithubProviderConfig, BetterAuthResetPasswordInput, BetterAuthVerificationEmailInput,
} from './engine-better-auth.internal.js'
export { pushSchema } from './engine-better-auth/migrate.js'
export { betterAuth } from 'better-auth'

/** Sign-in with Better Auth. It keeps its own session cookie, tables and routes, and you ask it the same way as every other engine. */
export function createBetterAuth<const R extends Roles, S extends typeof betterAuthSchema = typeof betterAuthSchema>(
  config: BetterAuthConfig<R, S>,
): BetterAuth<keyof R & string> {
  return createBetterAuthWith(config)
}
