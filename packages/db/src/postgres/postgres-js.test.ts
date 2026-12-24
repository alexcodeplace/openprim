import { expect, it, vi } from 'vitest'
import { getTransactionIdentity, type PostgresTransaction } from '../index.js'
import { postgresJs } from './postgres-js.js'

const mocks = vi.hoisted(() => ({
  drizzle: vi.fn(),
  postgres: vi.fn(() => ({})),
}))

vi.mock('postgres', () => ({ default: mocks.postgres }))
vi.mock('drizzle-orm/postgres-js', () => ({ drizzle: mocks.drizzle }))

it('refuses options in the place of the address, and an address that is missing', () => {
  for (const url of [{ connectionString: 'postgres://test' }, undefined, ''] as unknown as string[]) {
    expect(() => postgresJs(url)).toThrow('postgresJs needs the address of your database as text')
  }
  expect(mocks.postgres).not.toHaveBeenCalled()
})

it('wraps postgres-js transactions with normalized callback capabilities', async () => {
  const raw = {
    execute: vi.fn(async () => [{ value: 1 }]),
  }
  mocks.drizzle.mockReturnValue({
    transaction: async <T>(callback: (tx: typeof raw) => Promise<T>) => callback(raw),
  })

  const db = postgresJs('postgres://test')
  let escaped: PostgresTransaction<Record<string, unknown>> | undefined

  await db.transaction(async (tx) => {
    escaped = tx
    expect(getTransactionIdentity(tx)).toBe(getTransactionIdentity(tx))
    await expect(tx.execute<{ value: number }>({} as never)).resolves.toEqual([
      { value: 1 },
    ])
  })

  await expect(escaped!.execute({} as never)).rejects.toEqual(
    expect.objectContaining({ code: 'transaction-capability', reason: 'inactive' }),
  )
})
