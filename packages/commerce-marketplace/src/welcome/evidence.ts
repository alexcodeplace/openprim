import type { PostgresTransaction } from '@openprim/db'
import type { FraudHostStore } from '@openprim/affiliate/fraud'
import { copyFraudConfiguration } from '../conversions/fraud-configuration.js'
import { ReferralSettingsNotFoundError } from '@openprim/affiliate'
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
/** Validate one real configuration and preserve class/private-field receivers for every host method. */
export async function screeningHost<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, deps: WelcomeDependencies<S>): Promise<FraudHostStore> {
  if (!deps || typeof deps.fraudHost !== 'function') throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'fraudHost')
  const host = deps.fraudHost(tx)
  const supplied = await host.getFraudConfig()
  if (supplied === null) throw new ReferralSettingsNotFoundError()
  let config: ReturnType<typeof copyFraudConfiguration>
  try { config = copyFraudConfiguration(supplied) }
  catch { throw new ReferralWelcomeError('WELCOME_INTEGRITY') }
  return {
    findExistingUserIdByEmailCanonical: host.findExistingUserIdByEmailCanonical.bind(host),
    listReferrerCardFingerprints: host.listReferrerCardFingerprints.bind(host),
    getUserCardFingerprint: host.getUserCardFingerprint.bind(host),
    countDistinctReferrersForRefereeCardFingerprint: host.countDistinctReferrersForRefereeCardFingerprint.bind(host),
    getPurchaseCreatedAt: host.getPurchaseCreatedAt.bind(host),
    getUserIdentityRingFields: host.getUserIdentityRingFields.bind(host),
    getUserPhoneIndex: host.getUserPhoneIndex.bind(host),
    countSignupsByEmailDomainInWindow: host.countSignupsByEmailDomainInWindow.bind(host),
    getLinkConversionStats: host.getLinkConversionStats.bind(host),
    getPhoneBlindIndexes: host.getPhoneBlindIndexes.bind(host),
    async getFraudConfig() { return config },
  }
}
