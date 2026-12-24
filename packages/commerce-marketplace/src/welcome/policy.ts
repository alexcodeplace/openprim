import type { ReferralWelcomePolicy } from './types.js'
import * as base from '../conversions/validate.js'
import { invalid } from '../conversions/errors.js'

/** Pure original policy normalizer; public welcome wrappers retain their own structural error mapping. */
export function normalizeWelcomePolicy(value: ReferralWelcomePolicy): ReferralWelcomePolicy {
  base.object(value, 'policy')
  const result: ReferralWelcomePolicy = {
    programKey: base.programKey(value.programKey), version: base.identifier(value.version, 'version', 64),
    currency: base.currency(value.currency), amountMinor: base.amount(value.amountMinor, 'amountMinor'),
    validForSeconds: base.integer(value.validForSeconds, 'validForSeconds', 31536000),
    signupWindowSeconds: base.integer(value.signupWindowSeconds, 'signupWindowSeconds', 31536000),
    attributionModel: base.choice<'first-click' | 'last-click'>(value.attributionModel, ['first-click', 'last-click'], 'attributionModel'),
    reward: base.policy(value.reward),
  }
  if (result.amountMinor === 0n) invalid('amountMinor')
  if (result.reward.kind !== 'referral' || result.reward.programKey !== result.programKey
    || result.reward.currency !== result.currency) invalid('reward')
  return result
}
