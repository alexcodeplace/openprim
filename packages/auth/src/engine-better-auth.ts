import type { AuthEngine, SessionEnder } from './index.js'
import {
  createBetterAuthRuntimeWithContributions,
  type BetterAuthEngineConfig,
  type BetterAuthRuntime,
  betterAuthSchema,
} from './engine-better-auth.internal.js'

export {
  platformAccounts, baSession, baAccount, baVerification, baJwks, betterAuthSchema,
} from './engine-better-auth.internal.js'
export type {
  BetterAuthEngineConfig, BetterAuthRuntime, BetterAuthGithubProviderConfig,
  BetterAuthResetPasswordInput, BetterAuthVerificationEmailInput,
} from './engine-better-auth.internal.js'
export { pushSchema } from './engine-better-auth/migrate.js'
export { betterAuth } from 'better-auth'

export function createBetterAuthRuntime<S extends typeof betterAuthSchema>(
  config: BetterAuthEngineConfig<S>,
): BetterAuthRuntime {
  return createBetterAuthRuntimeWithContributions(config)
}

export function createBetterAuthEngine<S extends typeof betterAuthSchema>(
  config: BetterAuthEngineConfig<S>,
): AuthEngine & SessionEnder {
  return createBetterAuthRuntime(config).engine
}
