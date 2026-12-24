import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { applyDelta, lockCounter } from './counter.js'
import { findByIdempotencyKey, fingerprint } from './idempotency.js'

const key = {
  tenantId: 'tenant-a',
  account: 'account-a',
  meter: 'api.calls',
  periodId: 'period-a',
}

const dialect = new PgDialect()

function queryText(query: unknown): string {
  return dialect
    .sqlToQuery(query as Parameters<PgDialect['sqlToQuery']>[0])
    .sql.toLowerCase()
}

function fakeTransaction(execute: (query: unknown) => Promise<unknown>) {
  return {
    select: () => undefined,
    insert: () => undefined,
    update: () => undefined,
    delete: () => undefined,
    execute,
  }
}

describe('metering internal helpers', () => {
  it('creates the counter before locking it and returns its position', async () => {
    const statements: unknown[] = []
    const tx = fakeTransaction(async (query) => {
      statements.push(query)
      return statements.length === 1
        ? []
        : [{ committed: 4n, reserved: 2n }]
    })

    await expect(lockCounter(tx as never, key)).resolves.toEqual({
      committed: 4n,
      reserved: 2n,
    })

    expect(statements).toHaveLength(2)
    expect(queryText(statements[0])).toContain('insert into metering_counter')
    expect(queryText(statements[0])).toContain('on conflict')
    expect(queryText(statements[0])).toContain('do nothing')
    expect(queryText(statements[1])).toContain('select committed, reserved')
    expect(queryText(statements[1])).toContain('for update')
  })

  it('rejects oversized counter quantities before bigint conversion', async () => {
    const tx = fakeTransaction(async (query) =>
      queryText(query).includes('insert into metering_counter')
        ? []
        : [{ committed: '1'.repeat(101), reserved: '0' }],
    )

    await expect(lockCounter(tx as never, key)).rejects.toThrow('too many digits')
  })

  it('updates both counter components with the requested deltas', async () => {
    let statement: unknown
    const tx = fakeTransaction(async (query) => {
      statement = query
      return []
    })

    await applyDelta(tx as never, key, { committed: 3n, reserved: -1n })

    const text = queryText(statement)
    expect(text).toContain('update metering_counter')
    expect(text).toContain('committed = committed +')
    expect(text).toContain('reserved = reserved +')
  })

  it('fingerprints equal inputs identically and changes for every idempotency field', () => {
    const input = {
      subject: { tenantId: 'tenant-a', account: 'account-a' },
      meter: 'api.calls',
      units: 3n,
      expiresAt: new Date('2026-07-15T00:00:00.000Z'),
      periodId: 'period-a',
    }

    expect(
      fingerprint({
        ...input,
        subject: { account: input.subject.account, tenantId: input.subject.tenantId },
      }),
    ).toBe(fingerprint(input))
    expect(
      fingerprint({
        ...input,
        subject: { tenantId: 'tenant-b', account: 'account-a' },
      }),
    ).not.toBe(fingerprint(input))
    expect(
      fingerprint({
        ...input,
        subject: { tenantId: 'tenant-a', account: 'account-b' },
      }),
    ).not.toBe(fingerprint(input))
    expect(fingerprint({ ...input, meter: 'ocr.pages' })).not.toBe(fingerprint(input))
    expect(fingerprint({ ...input, units: 4n })).not.toBe(fingerprint(input))
    expect(
      fingerprint({ ...input, expiresAt: new Date('2026-07-16T00:00:00.000Z') }),
    ).not.toBe(fingerprint(input))
    expect(fingerprint({ ...input, periodId: 'period-b' })).not.toBe(fingerprint(input))
  })

  it('finds and maps a tenant-scoped reservation while locking the reservation row', async () => {
    let statement: unknown
    const tx = fakeTransaction(async (query) => {
      statement = query
      return {
        rows: [
          {
            id: 'reservation-a',
            tenant_id: 'tenant-a',
            idempotency_key: 'request-a',
            fingerprint: 'fingerprint-a',
            account: 'account-a',
            meter: 'api.calls',
            period_id: 'period-a',
            period_starts_at: '2026-07-01T00:00:00.000Z',
            period_ends_at: '2026-08-01T00:00:00.000Z',
            reserved_units: 3n,
            committed_units: null,
            status: 'reserved',
            applied_included_units: 10n,
            applied_hard_limit: 20n,
            applied_overage: 'allow',
            policy_version: 'policy-a',
            expires_at: '2026-07-15T00:00:00.000Z',
          },
        ],
      }
    })

    await expect(
      findByIdempotencyKey(tx as never, 'tenant-a', 'request-a'),
    ).resolves.toEqual({
      id: 'reservation-a',
      idempotencyKey: 'request-a',
      fingerprint: 'fingerprint-a',
      subject: { tenantId: 'tenant-a', account: 'account-a' },
      meter: 'api.calls',
      reservedUnits: 3n,
      status: 'reserved',
      period: {
        id: 'period-a',
        startsAt: new Date('2026-07-01T00:00:00.000Z'),
        endsAt: new Date('2026-08-01T00:00:00.000Z'),
      },
      appliedPolicy: {
        includedUnits: 10n,
        hardLimit: 20n,
        overage: 'allow',
        version: 'policy-a',
      },
      expiresAt: new Date('2026-07-15T00:00:00.000Z'),
    })

    expect(queryText(statement)).toContain('for update')
  })

  it('rejects oversized reservation quantities before bigint conversion', async () => {
    const tx = fakeTransaction(async () => ({
      rows: [{
        id: 'reservation-a', tenant_id: 'tenant-a', idempotency_key: 'request-a',
        fingerprint: 'fingerprint-a', account: 'account-a', meter: 'api.calls', period_id: 'period-a',
        period_starts_at: '2026-07-01T00:00:00.000Z', period_ends_at: '2026-08-01T00:00:00.000Z',
        reserved_units: '1'.repeat(101), committed_units: null, status: 'reserved',
        applied_included_units: '10', applied_hard_limit: null, applied_overage: 'deny',
        policy_version: 'policy-a', expires_at: '2026-07-15T00:00:00.000Z',
      }],
    }))

    await expect(findByIdempotencyKey(tx as never, 'tenant-a', 'request-a')).rejects.toThrow('too many digits')
  })
})
