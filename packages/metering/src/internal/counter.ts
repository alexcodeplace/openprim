import type { Transaction } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { asBigint } from './bigint.js'

export type CounterKey = {
  tenantId: string
  account: string
  meter: string
  periodId: string
}

export type CounterDelta = {
  committed?: bigint
  reserved?: bigint
}

type SqlExecutor = Pick<Transaction, 'execute'>

export async function lockCounter(
  tx: SqlExecutor,
  key: CounterKey,
): Promise<{ committed: bigint; reserved: bigint }> {
  await tx.execute(sql`
    INSERT INTO metering_counter (
      tenant_id, account, meter, period_id, committed, reserved
    ) VALUES (
      ${key.tenantId}, ${key.account}, ${key.meter}, ${key.periodId}, 0, 0
    )
    ON CONFLICT (tenant_id, account, meter, period_id) DO NOTHING
  `)

  const [row] = await tx.execute(sql`
    SELECT committed, reserved
    FROM metering_counter
    WHERE tenant_id = ${key.tenantId}
      AND account = ${key.account}
      AND meter = ${key.meter}
      AND period_id = ${key.periodId}
    FOR UPDATE
  `)
  if (!row) throw new Error('metering counter row missing after insert')

  return {
    committed: asBigint(row.committed, 'counter', 'committed'),
    reserved: asBigint(row.reserved, 'counter', 'reserved'),
  }
}

export async function applyDelta(
  tx: SqlExecutor,
  key: CounterKey,
  delta: CounterDelta,
): Promise<void> {
  await tx.execute(sql`
    UPDATE metering_counter
    SET committed = committed + ${delta.committed ?? 0n},
        reserved = reserved + ${delta.reserved ?? 0n}
    WHERE tenant_id = ${key.tenantId}
      AND account = ${key.account}
      AND meter = ${key.meter}
      AND period_id = ${key.periodId}
  `)
}
