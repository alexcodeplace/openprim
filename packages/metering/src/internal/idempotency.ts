import type { Transaction } from '@openprim/db'
import { sql } from 'drizzle-orm'
import type { Reservation as MeteringReservation } from '../types.js'
import { asBigint } from './bigint.js'

export type FingerprintInput = {
  subject: {
    tenantId: string
    account: string
  }
  meter: string
  units: bigint
  expiresAt: Date
  periodId: string
}

export type Reservation = MeteringReservation & { fingerprint: string }

type SqlExecutor = Pick<Transaction, 'execute'>

type SqlRow = Record<string, unknown>

function asDate(value: unknown, field: string): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(String(value))
  if (Number.isNaN(date.getTime())) throw new Error(`metering reservation returned invalid ${field}`)
  return date
}

export function fingerprint(input: FingerprintInput): string {
  return JSON.stringify([
    input.subject.tenantId,
    input.subject.account,
    input.meter,
    input.units.toString(),
    input.expiresAt.toISOString(),
    input.periodId,
  ])
}

function toReservation(row: SqlRow): Reservation {
  const committedUnits =
    row.committed_units === null || row.committed_units === undefined
      ? undefined
      : asBigint(row.committed_units, 'reservation', 'committed_units')
  const hardLimit =
    row.applied_hard_limit === null || row.applied_hard_limit === undefined
      ? undefined
      : asBigint(row.applied_hard_limit, 'reservation', 'applied_hard_limit')

  return {
    id: String(row.id),
    idempotencyKey: String(row.idempotency_key),
    fingerprint: String(row.fingerprint),
    subject: {
      tenantId: String(row.tenant_id),
      account: String(row.account),
    },
    meter: String(row.meter),
    reservedUnits: asBigint(row.reserved_units, 'reservation', 'reserved_units'),
    ...(committedUnits === undefined ? {} : { committedUnits }),
    status: row.status as MeteringReservation['status'],
    period: {
      id: String(row.period_id),
      startsAt: asDate(row.period_starts_at, 'period_starts_at'),
      endsAt: asDate(row.period_ends_at, 'period_ends_at'),
    },
    appliedPolicy: {
      includedUnits: asBigint(row.applied_included_units, 'reservation', 'applied_included_units'),
      ...(hardLimit === undefined ? {} : { hardLimit }),
      overage: row.applied_overage as MeteringReservation['appliedPolicy']['overage'],
      version: String(row.policy_version),
    },
    expiresAt: asDate(row.expires_at, 'expires_at'),
  }
}

export async function findByIdempotencyKey(
  q: SqlExecutor,
  tenantId: string,
  key: string,
): Promise<Reservation | undefined> {
  const [row] = await q.execute(sql`
    SELECT
      id,
      tenant_id,
      idempotency_key,
      fingerprint,
      account,
      meter,
      period_id,
      period_starts_at,
      period_ends_at,
      reserved_units,
      committed_units,
      status,
      applied_included_units,
      applied_hard_limit,
      applied_overage,
      policy_version,
      expires_at
    FROM metering_reservation
    WHERE tenant_id = ${tenantId}
      AND idempotency_key = ${key}
    FOR UPDATE
  `)
  return row ? toReservation(row) : undefined
}
