import { afterEach, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { neon } from './neon.js'

afterEach(() => { vi.unstubAllGlobals() })

it('passes the exact per-handle signal through the actual installed Neon SDK fetch call', async () => {
  const controller = new AbortController()
  const transport = vi.fn(async (_url: unknown, options: RequestInit) => {
    expect(options.signal).toBe(controller.signal)
    return new Response(JSON.stringify({ fields: [], rows: [], rowCount: 0, command: 'SELECT' }))
  })
  vi.stubGlobal('fetch', transport)
  const db = neon('postgresql://fixture:fixture@fixture.invalid/db', undefined, { fetchOptions: { signal: controller.signal } })
  await db.execute(sql`select 1`)
  expect(transport).toHaveBeenCalledOnce()
})

it('preserves an already-aborted signal and SDK sourceError without claiming server rollback', async () => {
  const controller = new AbortController()
  const reason = new Error('caller abort')
  controller.abort(reason)
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, options: RequestInit) => {
    options.signal!.throwIfAborted()
    throw new Error('unreachable transport')
  }))
  const db = neon('postgresql://fixture:fixture@fixture.invalid/db', undefined, { fetchOptions: { signal: controller.signal } })
  await expect(db.execute(sql`select 1`)).rejects.toMatchObject({ cause: { sourceError: reason } })
})

it('aborts an in-flight controlled transport using the caller signal', async () => {
  const controller = new AbortController()
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  vi.stubGlobal('fetch', vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true })
    entered()
  })))
  const db = neon('postgresql://fixture:fixture@fixture.invalid/db', undefined, { fetchOptions: { signal: controller.signal } })
  const operation = db.execute(sql`select 1`)
  const promise = Promise.resolve(operation)
  await started
  const reason = new Error('in-flight caller abort')
  controller.abort(reason)
  await expect(promise).rejects.toMatchObject({ cause: { sourceError: reason } })
})
