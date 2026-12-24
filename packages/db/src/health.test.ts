import { expect, it } from 'vitest'
import { aggregateHealth } from '@openprim/util/health'
import { startD1 } from '@tooling/vitest-config/d1'
import { dbHealth } from './health.js'
import type { Querier } from './index.js'
import { createPgliteClient } from './postgres/pglite.js'
import { createD1Client } from './sqlite/d1.js'

it('is ok when Postgres or D1 answers', async () => {
  const db = createPgliteClient()
  const { binding, stop } = await startD1()
  try {
    await expect(aggregateHealth([dbHealth(db), dbHealth(createD1Client(binding), 'd1')])).resolves.toMatchObject({
      status: 'ok', checks: [{ name: 'db', status: 'ok' }, { name: 'd1', status: 'ok' }],
    })
  } finally {
    await db.$client.close()
    await stop()
  }
}, 60_000)

it('is down when it does not, and keeps the error of the driver to itself', async () => {
  const dead = { execute: async () => { throw new Error('postgres://user:hunter2@db.internal:5432/prod') } } as unknown as Querier
  const health = await aggregateHealth([dbHealth(dead)])
  expect(health).toMatchObject({ status: 'down', checks: [{ name: 'db', detail: 'check failed' }] })
  expect(JSON.stringify(health)).not.toContain('hunter2')
})
