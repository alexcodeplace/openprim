import { sql, eq } from 'drizzle-orm'
import { it, expect, vi } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { createJobRegistry } from './index.js'
import {
  dispatchOutboxRow,
  enqueueOutbox,
  insertOutboxRow,
  outboxSchema,
  outboxTable,
} from './outbox.js'

type Env = Record<string, never>

const CREATE_OUTBOX = sql`
  CREATE TABLE outbox (
    id uuid PRIMARY KEY,
    aggregate_type text NOT NULL,
    aggregate_id text NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    processed_at timestamptz,
    failed_at timestamptz,
    retry_count integer NOT NULL DEFAULT 0,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT NOW()
  )
`

function outboxId(suffix: string): string {
  return `10000000-0000-4000-8000-${suffix.padStart(12, '0')}`
}

function okSchema() {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => ({ value: value as { x: number } }),
    },
  }
}

async function setupDb() {
  const db = createPgliteClient({ schema: outboxSchema })
  await db.execute(CREATE_OUTBOX)
  return db
}

it('insertOutboxRow inside a rolled-back tx leaves no row', async () => {
  const db = await setupDb()
  await expect(
    db.transaction(async (tx) => {
      await insertOutboxRow(tx, {
        id: outboxId('1'),
        aggregateType: 'deal',
        aggregateId: 'd1',
        eventType: 'deal.created',
        payload: { x: 1 },
      })
      throw new Error('rollback')
    }),
  ).rejects.toThrow('rollback')

  const rows = await db.select().from(outboxTable)
  expect(rows).toHaveLength(0)
})

it('dispatchOutboxRow sets processed_at and runs the handler', async () => {
  const db = await setupDb()
  const handler = vi.fn()
  const registry = createJobRegistry<Env>()
  registry.register('evt', okSchema(), handler)

  const row = await insertOutboxRow(db, {
    id: outboxId('2'),
    aggregateType: 'deal',
    aggregateId: 'd2',
    eventType: 'evt',
    payload: { x: 9 },
  })

  const result = await dispatchOutboxRow(registry, db, row, {})
  expect(result).toBe('dispatched')
  expect(handler).toHaveBeenCalledWith({}, { x: 9 }, { type: 'evt', payload: { x: 9 } })

  const [updated] = await db.select().from(outboxTable).where(eq(outboxTable.id, row.id))
  expect(updated?.processedAt).toBeInstanceOf(Date)
})

it('re-dispatch of an already-processed row is skipped', async () => {
  const db = await setupDb()
  const handler = vi.fn()
  const registry = createJobRegistry<Env>()
  registry.register('evt', okSchema(), handler)

  const row = await insertOutboxRow(db, {
    id: outboxId('3'),
    aggregateType: 'deal',
    aggregateId: 'd3',
    eventType: 'evt',
    payload: { x: 1 },
    processedAt: new Date(),
  })

  const result = await dispatchOutboxRow(registry, db, row, {})
  expect(result).toBe('skipped')
  expect(handler).not.toHaveBeenCalled()
})

it('enqueueOutbox sends outboxId and never throws', async () => {
  const send = vi.fn(async () => {})
  let arrived = () => {}
  send.mockImplementationOnce(() => new Promise<void>((resolve) => { arrived = resolve }))
  let done = false
  const sending = enqueueOutbox({ send }, outboxId('4')).then(() => { done = true })
  await new Promise((r) => setTimeout(r, 0))
  expect(done).toBe(false) // so `waitUntil` keeps the request open
  arrived()
  await sending
  expect(send).toHaveBeenCalledWith({ outboxId: outboxId('4') })

  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const failSend = vi.fn(async () => {
    throw new TypeError('queue down')
  })
  const throwSend = vi.fn((): Promise<void> => {
    throw new RangeError('no queue')
  })
  expect(() => enqueueOutbox({ send: failSend }, outboxId('5'))).not.toThrow()
  expect(() => enqueueOutbox({ send: throwSend }, outboxId('6'))).not.toThrow()
  await new Promise((r) => setTimeout(r, 0))
  expect(error.mock.calls.map(([line]) => line).sort()).toEqual([
    `the outbox row ${outboxId('5')} did not reach the queue: TypeError`,
    `the outbox row ${outboxId('6')} did not reach the queue: RangeError`,
  ])
  error.mockRestore()
})

it('a row that no handler can take is reported and processed, or stays for the next run when strict', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const db = await setupDb()
  const registry = createJobRegistry<Env>()
  registry.register('evt', { '~standard': { version: 1 as const, vendor: 'test', validate: () => ({ issues: [{ message: 'bad' }] }) } }, async () => {})
  const insert = (suffix: string, eventType: string) =>
    insertOutboxRow(db, { id: outboxId(suffix), aggregateType: 'deal', aggregateId: 'd1', eventType, payload: { x: 'bad' } })
  const processedAt = async (id: string) => (await db.select().from(outboxTable).where(eq(outboxTable.id, id)))[0]!.processedAt

  for (const [suffix, eventType, code] of [['6', 'evt', 'JOB_PAYLOAD_INVALID'], ['7', 'nobody', 'JOB_TYPE_UNKNOWN']] as const) {
    const row = await insert(suffix, eventType)
    const onTerminalFailure = vi.fn()
    await expect(dispatchOutboxRow(registry, db, row, {}, { strict: true, onTerminalFailure })).rejects.toThrow('job')
    expect(await processedAt(row.id)).toBeNull()
    expect(onTerminalFailure).not.toHaveBeenCalled()
    await dispatchOutboxRow(registry, db, row, {}, { onTerminalFailure })
    expect(onTerminalFailure.mock.calls[0]![0]).toMatchObject({ code })
    expect(await processedAt(row.id)).toBeInstanceOf(Date)
  }
  warn.mockRestore()
})

it('every row runs with one key for all, and the key can be made from the ID of the row', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const db = await setupDb()
  const registry = createJobRegistry<Env>()
  const ran: number[] = []
  registry.register('evt', okSchema(), async (_env, { x }) => { ran.push(x) })
  const keys = new Set<string>()
  const store = { seen: async (key: string) => keys.has(key), mark: async (key: string) => { keys.add(key) } }
  const insert = (n: number) => insertOutboxRow(db, { id: outboxId(String(n)), aggregateType: 'deal', aggregateId: 'd1', eventType: 'evt', payload: { x: n } })
  // Plain JavaScript can still pass a text.
  for (const n of [11, 12]) await dispatchOutboxRow(registry, db, await insert(n), {}, { idempotency: { key: 'evt' as never, store } })
  await dispatchOutboxRow(registry, db, await insert(13), {}, { idempotency: { key: (_job, id) => id, store } })
  expect(ran).toEqual([11, 12, 13])
  expect([...keys]).toEqual([`evt:${outboxId('11')}`, `evt:${outboxId('12')}`, outboxId('13')])
  expect(warn).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})
