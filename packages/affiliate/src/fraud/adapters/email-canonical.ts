import type { FraudAdapter, SignupCtx, FraudSignal, AdapterConfig } from '../types.js'
import { canonicalizeEmail } from '../email-canonical-fn.js'

export const emailCanonicalAdapter: FraudAdapter<SignupCtx> = {
  key: 'email-canonical',
  points: ['SIGNUP'],
  needs: ['userIdsWithEmail'],
  async evaluate(ctx: SignupCtx, _cfg: AdapterConfig): Promise<FraudSignal | null> {
    if (!ctx.refereeEmail) return null
    const canonical = canonicalizeEmail(ctx.refereeEmail)
    if (!canonical) return null

    // The new account can be in the answer itself.
    const userIds = await ctx.host.userIdsWithEmail!(canonical)
    if (userIds.every((id) => id === ctx.refereeUserId)) return null

    return {
      adapter: 'email-canonical',
      action: 'block',
      codes: ['CANONICAL_EMAIL_EXISTS'],
      detail: {},
    }
  },
}
