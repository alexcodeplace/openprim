import type { PostgresTransaction } from '@openprim/db'
import type { CommissionPolicy } from '@openprim/affiliate'
import type { AdapterConfig, FraudHostStore, FraudUser } from '@openprim/affiliate/fraud'
import type { ProgramConversionsSchema } from './schema.js'

export interface ProgramPurchaseLine {
  lineId: string
  productId?: string
  vendorId: string | null
  vendorOwnerUserId: string | null
  netMinor: bigint
  refundedNetMinor: bigint
}
export interface ProgramPurchaseFacts {
  checkoutId: string
  buyerUserId: string
  currency: string
  state: 'draft' | 'committed' | 'paid' | 'cancelled' | 'unknown'
  createdAt: Date
  paidAt: Date | null
  paymentRef: string | null
  confirmedAt: Date | null
  confirmationRef: string | null
  firstPaidPurchase: boolean | null
  rewardBudgetMinor: bigint
  lines: ProgramPurchaseLine[]
}
/** SQL-only host adapter; lock buyer then purchase and return original allocation and verified outcomes. */
export interface ProgramPurchaseReader<S extends ProgramConversionsSchema> {
  readPurchase(tx: PostgresTransaction<S>, checkoutId: string, programKey: string): Promise<ProgramPurchaseFacts | null>
}
export interface ProgramFraudUser extends FraudUser {
  /** The browser this user came with, as you saved it, or null. */
  visitorRef: string | null
}
export interface ProgramFraudHostStore extends FraudHostStore {
  users(ids: string[]): Promise<ProgramFraudUser[]>
}
export interface ProgramRewardPolicy {
  programKey: string
  version: string
  kind: 'affiliate' | 'referral'
  currency: string
  attributionModel: 'first-click' | 'last-click'
  firstPurchaseOnly: boolean
  maxOrdersPerBuyer: number
  earningWindowSeconds: number
  accountPurpose: string
  accountKind: 'cash' | 'credit'
  maturityAnchor: 'paid' | 'confirmed'
  holdSeconds: number
  withdrawalAnchor: 'paid' | 'confirmed' | 'never'
  withdrawalDelaySeconds: number
}
export interface FreezeProgramConversionInput {
  checkoutId: string
  buyerUserId: string
  receiptId: string | null
  visitorRef: string
  policy: ProgramRewardPolicy
}
export interface ProgramConversionTarget { conversionId: string; checkoutId: string; buyerUserId: string }
export interface FreezeProgramConversionDependencies<S extends ProgramConversionsSchema> {
  source: ProgramPurchaseReader<S>
  commission: CommissionPolicy
}
export interface ReconcileProgramConversionDependencies<S extends ProgramConversionsSchema> {
  source: ProgramPurchaseReader<S>
  fraudHost(tx: PostgresTransaction<S>): ProgramFraudHostStore
  /** Your settings for each fraud check. A check that isn't named is on. */
  fraudConfig: Record<string, AdapterConfig>
}
export type ProgramConversionState = 'frozen' | 'waiting' | 'held' | 'credited' | 'reversed' | 'excluded' | 'cancelled'
/** `FRAUD_CONFIG_MISSING` is only in rows that were saved before the settings became a value. Reconciling checks them again. */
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
/** What the buyer sees of a reward. */
export type BuyerProgramConversion = Omit<ProgramConversion,
  'beneficiaryUserId' | 'nominalMinor' | 'creditedMinor' | 'reversedMinor' | 'accountId' | 'creditId'>
/** Everything for the partner and for `affiliate.manage`. For the buyer, who the partner is, the amounts and the account are left out. */
export type ProgramConversionView = BuyerProgramConversion & Partial<ProgramConversion>
export interface ProgramConversionCursor { createdAt: Date; id: string }
export interface ListProgramConversionsInput { ownerUserId: string; programKey?: string; limit: number; cursor?: ProgramConversionCursor }
export interface ProgramConversionPage { items: ProgramConversion[]; nextCursor: ProgramConversionCursor | null }
export interface ProgramConversionWorkInput { limit: number; cursor?: ProgramConversionCursor }
export interface ProgramConversionWorkPage { items: ProgramConversionTarget[]; nextCursor: ProgramConversionCursor | null }
export type ProgramConversionOperation = 'credit' | 'authorization' | 'reversal'
