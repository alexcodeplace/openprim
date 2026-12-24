import type { PostgresTransaction } from '@openprim/db'
import type { ProgramRewardPolicy } from '../conversions/types.js'
import type { AdapterConfig, FraudHostStore } from '@openprim/affiliate/fraud'
import type { WelcomeDbSchema } from './schema.js'

export interface WelcomeSignupFacts {
  userId: string
  signupEventId: string
  createdAt: Date
  receiptId: string | null
  visitorRef: string | null
  email: string
  phone: string | null
  cfBotScore: number | null
}
/** SQL-only source over the original authenticated registration event; lock account before event. */
export interface WelcomeSignupReader<S extends WelcomeDbSchema> {
  readSignup(tx: PostgresTransaction<S>, userId: string): Promise<WelcomeSignupFacts | null>
}
export interface ReferralWelcomePolicy {
  programKey: string
  version: string
  currency: string
  amountMinor: bigint
  validForSeconds: number
  signupWindowSeconds: number
  attributionModel: 'first-click' | 'last-click'
  reward: ProgramRewardPolicy
}
export type WelcomePolicySettings = Omit<ReferralWelcomePolicy, 'amountMinor'>
export interface IssueReferralWelcomeInput { userId: string; policy: ReferralWelcomePolicy }
export interface WelcomeDependencies<S extends WelcomeDbSchema> {
  source: WelcomeSignupReader<S>
  fraudHost(tx: PostgresTransaction<S>): FraudHostStore
  /** Your settings for each fraud check. A check that isn't named is on. */
  fraudConfig: Record<string, AdapterConfig>
}
export type WelcomeBindingState = 'accepted' | 'held' | 'excluded' | 'rejected'
export type WelcomeIncentiveState = 'pending' | 'issued' | 'expired' | 'none'
export type WelcomeReason = 'NO_ATTRIBUTION' | 'SIGNUP_WINDOW_EXPIRED' | 'LATE_ATTRIBUTION'
  | 'SELF_REFERRAL' | 'REFERRAL_CONFLICT' | 'FRAUD_HOLD' | 'FRAUD_BLOCK' | 'INCENTIVE_EXPIRED' | 'REVIEW_REJECTED'
export interface ReferralWelcome {
  id: string
  userId: string
  programKey: string
  beneficiaryUserId: string | null
  referralId: string | null
  bindingState: WelcomeBindingState
  incentiveState: WelcomeIncentiveState
  reason: WelcomeReason | null
  promotionId: string | null
  promotionCode: string | null
  promotionSealedAt: Date | null
  amountMinor: bigint
  currency: string
  expiresAt: Date
  createdAt: Date
}
export interface WelcomeTarget { userId: string; programKey: string }
export interface ReviewReferralWelcomeInput {
  grantId: string
  operationId: string
  action: 'retry' | 'reject'
  reason: string
}

export interface FreezeSignupReferralInput { checkoutId: string; buyerUserId: string; programKey: string }
