import type { Querier, Schema, TransactionalDatabase } from '@openprim/db'

export type MeterKey = string

export type SubjectRef = {
  tenantId: string
  account: string
}

export type Period = {
  id: string
  startsAt: Date
  endsAt: Date
}

export type Overage = 'deny' | 'allow'

export type EntitlementPolicy = {
  meter: MeterKey
  includedUnits: bigint
  hardLimit?: bigint
  overage: Overage
  period: Period
  version: string
}

export type Reservation = {
  id: string
  idempotencyKey: string
  subject: SubjectRef
  meter: MeterKey
  reservedUnits: bigint
  committedUnits?: bigint
  status: 'reserved' | 'committed' | 'released' | 'expired'
  period: Period
  appliedPolicy: {
    includedUnits: bigint
    hardLimit?: bigint
    overage: Overage
    version: string
  }
  expiresAt: Date
}

export type CommitResult = {
  reservation: Reservation
  committedUnits: bigint
  releasedUnits: bigint
}

export type UsageQuery<Meter extends MeterKey = MeterKey> =
  | { subject: SubjectRef; meter: Meter; at: Date }
  | { subject: SubjectRef; meter: Meter; periodId: string }

export type UsageView = {
  period: Period
  committed: bigint
  reserved: bigint
  includedRemaining: bigint
  capacityRemaining: bigint | null
}

export type Clock = () => Date

export interface PolicyStore {
  resolve(subject: SubjectRef, meter: MeterKey, at: Date): Promise<EntitlementPolicy | null>
}

/** `plans.monthlyLimits` of `@openprim/entitlements/plans` says which meters there are. Policies without this take any text. */
export type NamedMeters<Meter extends MeterKey> = { readonly '~meters'?: readonly Meter[] }

export interface RatingStore {
  rule(meter: MeterKey, at: Date): Promise<RatingRule | null>
}

export type RatingRule = {
  meter: MeterKey
  ruleVersion: string
  effectiveFrom: Date
  numerator: bigint
  denominator: bigint
}

export type MeteringLedgerUsage = {
  reservationId: string
  subject: SubjectRef
  meter: MeterKey
  units: bigint
  ruleVersion?: string
}

export interface MeteringLedgerPort {
  post(usage: MeteringLedgerUsage): Promise<void>
}

export type MeteringQuerier<S extends Schema = Record<string, never>> = Querier<S>

export type MeteringDatabase<S extends Schema = Record<string, never>> = TransactionalDatabase<S>

export type UseInput<Meter extends MeterKey = MeterKey> = {
  /** What you count for, such as a customer. */
  account: string
  /** Leave it out when it is the same as `account`. */
  tenantId?: string
  meter: Meter
  /** The most that the work can use. */
  units: bigint
  /** The same for every try of the same work. Once it has succeeded, the work never runs again under this key. */
  idempotencyKey: string
  /** Longer than the work ever takes, because after this time another try may start. The default is five minutes. */
  maxMs?: number
}

export interface MeteringService<Meter extends MeterKey = MeterKey> {
  resolve(subject: SubjectRef, meter: Meter, at: Date): Promise<EntitlementPolicy | null>

  reserve(input: {
    subject: SubjectRef
    meter: Meter
    units: bigint
    idempotencyKey: string
    expiresAt: Date
  }): Promise<Reservation>

  commit(reservationId: string, actualUnits: bigint): Promise<CommitResult>

  release(reservationId: string): Promise<void>

  expireStale(before: Date, limit: number): Promise<number>

  usage(query: UsageQuery<Meter>): Promise<UsageView>

  /**
   * Holds the units, does the work and counts what it used: the number that `work` returns, or all of them when it returns nothing.
   * When the work throws, the units are free again, and you can try once more with the same key. For work that outlives a request, use
   * `reserve` and `commit`.
   */
  use(input: UseInput<Meter>, work: () => Promise<bigint | void>): Promise<CommitResult>
}
