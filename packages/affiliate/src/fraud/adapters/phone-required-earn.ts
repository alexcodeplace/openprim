import type { FraudAdapter, EarnCtx, FraudSignal, AdapterConfig } from '../types.js'

export const phoneRequiredEarnAdapter: FraudAdapter<EarnCtx> = {
  key: 'phone-required-earn',
  points: ['EARN'],
  async evaluate({ referrer, referee }: EarnCtx, _cfg: AdapterConfig): Promise<FraudSignal | null> {
    if (!referrer.phoneIndex || !referee.phoneIndex) {
      return {
        adapter: 'phone-required-earn',
        action: 'block',
        codes: ['MISSING_VERIFIED_PHONE'],
        detail: { referrerHasPhone: !!referrer.phoneIndex, refereeHasPhone: !!referee.phoneIndex },
      }
    }

    // Same phone number on both accounts
    if (referrer.phoneIndex === referee.phoneIndex) {
      return {
        adapter: 'phone-required-earn',
        action: 'block',
        codes: ['SHARED_PHONE_NUMBER'],
        detail: {},
      }
    }

    return null
  },
}
