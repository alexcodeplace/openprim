import type { FraudAdapter, EarnCtx, FraudSignal, AdapterConfig } from '../types.js'

export const identityRingAdapter: FraudAdapter<EarnCtx> = {
  key: 'identity-ring',
  points: ['EARN'],
  async evaluate({ referrer, referee }: EarnCtx, _cfg: AdapterConfig): Promise<FraudSignal | null> {
    // userId equality
    if (referrer.id === referee.id) {
      return {
        adapter: 'identity-ring',
        action: 'block',
        codes: ['SELF_REFERRAL_USER_ID'],
        detail: { matchField: 'userId' },
      }
    }

    // CRITICAL: skip empty/null before equality — empty string matches empty string
    if (referrer.phoneIndex && referrer.phoneIndex === referee.phoneIndex) {
      return {
        adapter: 'identity-ring',
        action: 'block',
        codes: ['SELF_REFERRAL_PHONE'],
        detail: { matchField: 'phoneIndex' },
      }
    }

    if (referrer.emailIndex && referrer.emailIndex === referee.emailIndex) {
      return {
        adapter: 'identity-ring',
        action: 'block',
        codes: ['SELF_REFERRAL_EMAIL_CANONICAL'],
        detail: { matchField: 'emailCanonicalIndex' },
      }
    }

    return null
  },
}
