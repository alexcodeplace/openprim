import { drizzle } from 'drizzle-orm/neon-http'
import { beforeEach, expect, it, vi } from 'vitest'
import { fromDrizzle } from '../index.js'
import { supportsPostgresTransactions } from '../locking.js'
import { neon } from './neon.js'

const mocks = vi.hoisted(() => ({ connect: vi.fn(), close: vi.fn(), on: vi.fn() }))
vi.mock('./neon-serverless.js', () => ({ createNeonServerlessClient: mocks.connect }))

const url = 'postgresql://u:p@h.example.test/db'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.close.mockResolvedValue(undefined)
  mocks.connect.mockReturnValue({
    $client: { on: mocks.on }, close: mocks.close, transaction: async (run: (tx: string) => unknown, config: unknown) => [await run('tx'), config],
  })
})

it('opens a connection for each transaction, and closes it', async () => {
  const schema = {}
  const logger = { logQuery: () => undefined }
  const db = neon(url, schema, { logger })
  expect(mocks.connect).not.toHaveBeenCalled()
  const config = { isolationLevel: 'serializable' } as const
  await expect(db.transaction(async () => 'result', config)).resolves.toEqual(['result', config])
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith({ connectionString: url, schema, logger })
  await db.transaction(async () => 'result')
  expect(mocks.connect).toHaveBeenCalledTimes(2)
  expect(mocks.close).toHaveBeenCalledTimes(2)
})

it('closes the connection when the transaction fails, and gives the error of the transaction', async () => {
  const wrong = new Error('from the callback')
  mocks.close.mockRejectedValue(new Error('from closing'))
  await expect(neon(url).transaction(async () => { throw wrong })).rejects.toBe(wrong)
  expect(mocks.close).toHaveBeenCalledOnce()
})

it('does not call a transaction failed because closing failed', async () => {
  mocks.close.mockRejectedValue(new Error('from closing'))
  await expect(neon(url).transaction(async () => 'result')).resolves.toEqual(['result', undefined])
})

it.each(['when the transaction did not', 'and again after the transaction did'])('gives the connection back %s, because closing waits for it', async (how) => {
  let givenBack!: () => void
  mocks.close.mockReturnValue(new Promise<void>((resolve) => { givenBack = resolve }))
  let given = false
  const release = vi.fn(() => {
    if (given) throw new Error('Release called on client which has already been released to the pool.')
    given = true
    givenBack()
  })
  const failed = new Error('begin failed')
  mocks.connect.mockReturnValue({
    $client: { on: mocks.on }, close: mocks.close,
    transaction: async () => {
      for (const [event, listener] of mocks.on.mock.calls) if (event === 'connect') listener({ on: vi.fn(), release })
      if (how.startsWith('and')) release()
      throw failed
    },
  })
  await expect(neon(url).transaction(async () => 'result')).rejects.toBe(failed)
  expect(release).toHaveBeenLastCalledWith(true)
})

it('counts as a client with transactions, and Drizzle\'s own client over HTTP does not', () => {
  const db = neon(url)
  expect(supportsPostgresTransactions(db)).toBe(true)
  expect(fromDrizzle(db as never)).toBe(db)
  const plain = fromDrizzle(drizzle(url))
  expect(typeof plain.transaction).toBe('function')
  expect(supportsPostgresTransactions(plain)).toBe(false)
})
