/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { createSnapshots, type SnapshotEntry, type SnapshotStore } from '../snapshot.js'
import { durableObjectSnapshots } from './durable-object.js'
import { testSnapshotStore } from './store-contract.js'

/** The documented maximum for one get() or put(). Local workerd does not enforce it, so these tests do. */
const DOCUMENTED_KEYS_PER_CALL = 128

const entry = (name: string, at: number, value: string = String(at)): SnapshotEntry => ({ name, at, value })
const page = (i: number) => `page-${i}`
const pages = (count: number, at: number) => Array.from({ length: count }, (_, i) => entry(page(i), at))

let objects = 0

describe.each([
  ['SQLite-backed', env.SQLITE],
  ['key-value-backed', env.KEY_VALUE],
])('a %s object', (kind, namespace) => {
  /** A new, empty object. */
  const createStub = () => namespace.getByName(`test-${objects++}`)

  /** Its stub as a store with real promises: `expect().rejects` takes the callable promise of an RPC call for a function. */
  const createStore = (): SnapshotStore => {
    const stub = createStub()
    return { keep: async (entries) => stub.keep(entries), read: async (names) => stub.read(names) }
  }

  it('has the storage this suite is about', async () => {
    const hasSql = await runInDurableObject(createStub(), (_object, state) => {
      try {
        return state.storage.sql.exec('SELECT 1 AS one').one().one === 1
      } catch {
        return false
      }
    })
    expect(hasSql).toBe(kind === 'SQLite-backed')
  })

  it('has a stub that is a SnapshotStore, checked by its real result types', async () => {
    const stub = createStub()
    const store: SnapshotStore = stub
    expectTypeOf<Awaited<ReturnType<typeof stub.read>>>().not.toBeNever()
    expectTypeOf<Awaited<ReturnType<typeof stub.keep>>>().not.toBeNever()
    await expect(createSnapshots({ store }).refresh('home', async () => [1])).resolves.toMatchObject({ value: [1], kept: true })
    await expect(createSnapshots({ store }).read('home')).resolves.toMatchObject({ value: [1] })
  })

  describe('through its stub', () => {
    testSnapshotStore(createStore)
  })

  it('keeps snapshots when the object is evicted from memory', async () => {
    const stub = createStub()
    await stub.keep([entry('home', 1)])
    await evictDurableObject(stub)
    await expect(stub.read(['home'])).resolves.toEqual([entry('home', 1)])
  })

  it.each([
    ['newer first', [2, 1]],
    ['older first', [1, 2]],
  ])('two racing writers leave the newer snapshot (%s)', async (_order, times) => {
    const stub = createStub()
    await Promise.all(times.map((at) => stub.keep(pages(200, at))))
    const stored = await stub.read(pages(200, 0).map(({ name }) => name))
    expect(stored).toHaveLength(200)
    expect(new Set(stored.map(({ at }) => at))).toEqual(new Set([2]))
  })

  it.each([
    ['newer first', [2, 1]],
    ['older first', [1, 2]],
  ])('two writers racing inside the object leave the newer snapshot (%s)', async (_order, times) => {
    const stored = await runInDurableObject(createStub(), async (_object, state) => {
      const store = durableObjectSnapshots(state.storage)
      await Promise.all(times.map((at) => store.keep(pages(200, at))))
      return store.read(pages(200, 0).map(({ name }) => name))
    })
    expect(stored).toHaveLength(200)
    expect(new Set(stored.map(({ at }) => at))).toEqual(new Set([2]))
  })

  it('a read during a keep sees all of it or nothing', async () => {
    const seen = await runInDurableObject(createStub(), async (_object, state) => {
      const store = durableObjectSnapshots(state.storage)
      const names = pages(300, 0).map(({ name }) => name)
      await store.keep(pages(300, 1))
      const [before, , after] = await Promise.all([store.read(names), store.keep(pages(300, 2)), store.read(names)])
      return [before, after].map((stored) => [...new Set(stored.map(({ at }) => at))])
    })
    expect(seen).toEqual([[1], [2]])
  })

  it('a call that fails midway changes nothing, and the object still works', async () => {
    const store = createStore()
    await store.keep([entry(page(0), 1)])
    // Over the documented 8 MB of a row, in the second group of keys, so the storage fails after it took the first group.
    const tooBig = entry('too-big', 2, 'x'.repeat(9_000_000))
    await expect(store.keep([...pages(200, 2), tooBig])).rejects.toThrow(/too big/i)
    const names = [...pages(200, 0).map(({ name }) => name), 'too-big']
    await expect(store.read(names)).resolves.toEqual([entry(page(0), 1)])
    await expect(store.keep([entry(page(0), 2)])).resolves.toEqual([page(0)])
  })

  it('stays within the documented number of keys for one storage call, in one transaction', async () => {
    const { calls, transactions, kept, read } = await runInDurableObject(createStub(), async (_object, state) => {
      const calls: number[] = []
      let transactions = 0
      const count = (keys: number) => {
        calls.push(keys)
        if (keys > DOCUMENTED_KEYS_PER_CALL) throw new RangeError('too many keys')
      }
      const store = durableObjectSnapshots({
        transaction: (closure) => {
          transactions++
          return state.storage.transaction((txn) =>
            closure(
              new Proxy(txn, {
                get: (target, method) => (keys: string[] | Record<string, unknown>) => {
                  count(Array.isArray(keys) ? keys.length : Object.keys(keys).length)
                  return method === 'get' ? target.get(keys as string[]) : target.put(keys as Record<string, unknown>)
                },
              }),
            ),
          )
        },
      })
      const kept = await store.keep(pages(300, 1))
      const afterKeep = transactions
      const read = await store.read(pages(300, 0).map(({ name }) => name))
      return { calls, transactions: afterKeep, kept: kept.length, read: read.length }
    })
    expect({ transactions, kept, read }).toEqual({ transactions: 1, kept: 300, read: 300 })
    expect(calls).toEqual([128, 128, 44, 128, 128, 44, 128, 128, 44])
  })

  it('never touches the other keys of the object', async () => {
    const keys = await runInDurableObject(createStub(), async (_object, state) => {
      await state.storage.put({ home: 'mine', 'snapshot:home': 'mine' })
      const store = durableObjectSnapshots(state.storage)
      const before = await store.read(['home'])
      await store.keep([entry('home', 1)])
      return { before, all: Object.fromEntries(await state.storage.list()) }
    })
    expect(keys).toEqual({
      before: [],
      all: { home: 'mine', 'snapshot:home': 'mine', 'openprim:snapshot:home': { at: 1, value: '1' } },
    })
  })
})
