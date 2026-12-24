import type { Querier } from '@openprim/db'
import type { FraudHostStore, FraudParties } from './host-store.js'

/** Adopter DB handle — generic over the host's combined schema. */
export type FraudDb = Querier<Record<string, unknown>>

export type FraudAction = 'pass' | 'flag' | 'hold' | 'block'

export type DecisionPoint = 'CLICK' | 'SIGNUP' | 'EARN' | 'WITHDRAW'

export type StoredDecisionPoint = 'click' | 'signup' | 'earn' | 'withdraw'

// Exhaustive map: in-memory domain enum (uppercase) → persisted/queryable representation (lowercase).
// Record<DecisionPoint, …> fails to compile if DecisionPoint gains a member.
const DECISION_POINT_STORAGE: Record<DecisionPoint, StoredDecisionPoint> = {
  CLICK: 'click',
  SIGNUP: 'signup',
  EARN: 'earn',
  WITHDRAW: 'withdraw',
}

export function toStoredDecisionPoint(point: DecisionPoint): StoredDecisionPoint {
  return DECISION_POINT_STORAGE[point]
}

export interface FraudSignal {
  adapter: string
  action: FraudAction
  codes: string[]
  score?: number
  detail?: Record<string, unknown>
}

export interface AdapterConfig {
  enabled: boolean
  /** Downgrade the adapter's natural action to at most this level. */
  action?: FraudAction
  params?: Record<string, unknown>
}

export interface FraudAdapter<Ctx = unknown> {
  /** Stable config key — must match fraud_config[key] and registry. */
  key: string
  points: DecisionPoint[]
  /** The optional functions of the host store that this check calls. While it is on, your app has to have them. */
  needs?: (keyof FraudHostStore)[]
  evaluate(ctx: Ctx, cfg: AdapterConfig): Promise<FraudSignal | null>
}

export interface PipelineResult {
  action: FraudAction
  signals: FraudSignal[]
}

export interface ClickCtx {
  ipHash: string
  userAgent: string
  country: string
  refererUrl: string
  linkId: string
  visitorId?: string
}

export interface SignupCtx {
  db: FraudDb
  host: FraudHostStore
  refereeUserId: string
  refereeEmail: string
  refereePhone?: string
  visitorId?: string
  ipHash?: string
  cfBotScore?: number
}

/** `referrer` and `referee` come from `fraudParties`. */
interface EarnFields extends FraudParties {
  db: FraudDb
  host: FraudHostStore
  purchaseId: string
  visitorIdReferee?: string
  visitorIdReferrer?: string
}
export interface LegacyEarnCtx extends EarnFields {
  referralId: string
  platformNetAgorot: number
  programConversionId?: never
  currency?: never
  platformNetMinor?: never
}
export interface ProgramEarnCtx extends EarnFields {
  programConversionId: string
  currency: string
  platformNetMinor: bigint
  /** Where the buyer's click came from and when, as it was saved before the payment. */
  evidence(): Promise<{ ipHash: string; attributedAt: Date }>
  /** How many buyers came from this address in the last hours. */
  countBuyersWithIp(ipHash: string, windowHours: number): Promise<number>
  /** How many people sent you at least one of these users. */
  countReferrersOf(userIds: string[]): Promise<number>
  referralId?: never
  platformNetAgorot?: never
}
export type EarnCtx = LegacyEarnCtx | ProgramEarnCtx

export interface WithdrawCtx {
  db: FraudDb
  userId: string
  amountAgorot: number
  affiliateId: string
}
