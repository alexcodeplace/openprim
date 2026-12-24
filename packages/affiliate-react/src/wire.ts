/**
 * What your server answers, as plain data. These are types of this package, so that a browser app doesn't have to install the shop, the
 * ledger and the payouts to describe their answers. `wire.test.ts` keeps them equal to the originals.
 */
export interface EnrollAffiliateInput { accepted: true; termsVersion: string }
export interface CreateProgramLinkInput { operationId: string; programKey: string; kind: 'affiliate' | 'referral'; targetPath: string }
export interface SetProgramLinkActiveInput { linkId: string; active: boolean }

export interface ProgramEnrollment {
  id: string
  userId: string
  status: 'active' | 'suspended' | 'revoked'
  termsVersion: string
  termsAcceptedAt: Date
  enrolledAt: Date
  suspendedAt: Date | null
  suspensionReason: string | null
}
export interface ProgramLink {
  id: string
  ownerUserId: string
  programKey: string
  kind: 'affiliate' | 'referral'
  code: string
  targetPath: string
  active: boolean
  createdAt: Date
}
export interface ProgramLinkPage { items: ProgramLink[]; nextCursor: string | null }

export type ProgramConversionState = 'frozen' | 'waiting' | 'held' | 'credited' | 'reversed' | 'excluded' | 'cancelled'
export type ProgramConversionReason = 'NO_ATTRIBUTION' | 'NO_ELIGIBLE_REWARD' | 'SELF_REFERRAL'
  | 'FIRST_PURCHASE_PENDING' | 'NOT_FIRST_PURCHASE' | 'ORDER_LIMIT' | 'EARNING_WINDOW_EXPIRED'
  | 'MEMBERSHIP_INACTIVE' | 'FRAUD_CONFIG_MISSING' | 'FRAUD_HOLD' | 'FRAUD_BLOCK'
  | 'CONFIRMATION_REQUIRED' | 'FULL_REFUND' | 'SIGNUP_BINDING_HELD' | 'SIGNUP_BINDING_REJECTED'
export interface ProgramConversion {
  id: string
  checkoutId: string
  programKey: string
  kind: 'affiliate' | 'referral'
  beneficiaryUserId: string | null
  state: ProgramConversionState
  currency: string
  nominalMinor: bigint
  creditedMinor: bigint
  reversedMinor: bigint
  reason: ProgramConversionReason | null
  signalCodes: string[]
  accountId: string | null
  creditId: string | null
  matureAt: Date | null
  withdrawableAt: Date | null
  createdAt: Date
}
export interface ProgramConversionPage { items: ProgramConversion[]; nextCursor: string | null }

export interface ReferralWelcome {
  id: string
  userId: string
  programKey: string
  beneficiaryUserId: string | null
  referralId: string | null
  bindingState: 'accepted' | 'held' | 'excluded' | 'rejected'
  incentiveState: 'pending' | 'issued' | 'expired' | 'none'
  reason: 'NO_ATTRIBUTION' | 'SIGNUP_WINDOW_EXPIRED' | 'LATE_ATTRIBUTION' | 'SELF_REFERRAL' | 'REFERRAL_CONFLICT'
    | 'FRAUD_HOLD' | 'FRAUD_BLOCK' | 'INCENTIVE_EXPIRED' | 'REVIEW_REJECTED' | null
  promotionId: string | null
  promotionCode: string | null
  promotionSealedAt: Date | null
  amountMinor: bigint
  currency: string
  expiresAt: Date
  createdAt: Date
}

export interface AccountBalance {
  account: {
    id: string
    ownerRef: string
    purpose: string
    currency: string
    kind: 'cash' | 'credit'
    status: 'active' | 'frozen'
    createdAt: Date
  }
  pendingMinor: bigint
  maturedMinor: bigint
  carriedDebtMinor: bigint
  withdrawableMinor: bigint
  lifetimeEarnedMinor: bigint
}

export interface ReviewedPayout {
  readonly payoutId: string
  readonly funding:
    | { readonly kind: 'affiliate'; readonly ownerId: string; readonly enrollmentId: string }
    | { readonly kind: 'account'; readonly accountId: string; readonly ownerRef: string }
  readonly amountMinor: bigint
  readonly currency: string
  readonly provider: string
  readonly recipient: { readonly kind: 'email' | 'account'; readonly id: string }
  readonly state: 'ready' | 'submitting' | 'submitted' | 'pending' | 'unknown' | 'paid' | 'failed' | 'cancelled'
  readonly providerRef: string | null
  readonly errorCode: string | null
}
