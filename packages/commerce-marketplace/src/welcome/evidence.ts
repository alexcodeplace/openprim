import type { PostgresTransaction } from '@openprim/db'
import type { BindReferralInput } from '@openprim/affiliate'
import { copyFraudConfiguration } from '../conversions/fraud-configuration.js'
import { databaseNow } from '../conversions/rows.js'
import { ReferralWelcomeError } from './errors.js'
import { signup } from './validate.js'
import type { WelcomeDbSchema } from './schema.js'
import type { WelcomeDependencies, WelcomeSignupFacts, WelcomeSignupReader } from './types.js'

export async function readSignup<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, source: WelcomeSignupReader<S>, userId: string): Promise<WelcomeSignupFacts> {
  if (!source || typeof source.readSignup !== 'function') throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'source')
  const result = await source.readSignup(tx, userId)
  if (!result || result.userId !== userId) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
  let facts: WelcomeSignupFacts
  try { facts = signup(result) }
  catch { throw new ReferralWelcomeError('WELCOME_INTEGRITY') }
  if (facts.createdAt > await databaseNow(tx)) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  return facts
}
/** What the fraud checks need from the app, with the settings checked before anything is stored. */
export function screening<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, deps: WelcomeDependencies<S>): Pick<BindReferralInput, 'host' | 'fraudConfig'> {
  if (!deps || typeof deps.fraudHost !== 'function') throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'fraudHost')
  let fraudConfig: BindReferralInput['fraudConfig']
  try { fraudConfig = copyFraudConfiguration(deps.fraudConfig) }
  catch { throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'fraudConfig') }
  return { host: deps.fraudHost(tx), fraudConfig }
}
