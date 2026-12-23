import { it, expect, vi } from 'vitest'
import {
  createJobRegistry,
  TerminalJobError,
  type IdempotencyStore,
  type JobEnvelope,
} from './index.js'

type Env = { tag: string }

function okSchema() {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) =>
        typeof value === 'object' && value !== null && 'n' in value
          ? { value: value as { n: number } }
          : { issues: [{ message: 'bad payload' }] },
    },
  }
}

function rejectSchema() {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: () => ({ issues: [{ message: 'invalid' }] }),
    },
  }
}

it('register + dispatch routes by type to the right handler', async () => {
  const registry = createJobRegistry<Env>()
  const a = vi.fn()
  const b = vi.fn()
  registry.register('a', okSchema(), async (env, payload) => {
    a(env, payload)
  })
  registry.register('b', okSchema(), async (env, payload) => {
    b(env, payload)
  })

  await registry.dispatch({ tag: 'env' }, { type: 'b', payload: { n: 2 } })
  expect(a).not.toHaveBeenCalled()
  expect(b).toHaveBeenCalledWith({ tag: 'env' }, { n: 2 })
})

it('unknown type → completes without throw (ack path), handler not called', async () => {
  const registry = createJobRegistry<Env>()
  const handle = vi.fn()
  registry.register('known', okSchema(), handle)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  await expect(
    registry.dispatch({ tag: 'env' }, { type: 'missing', payload: {} }),
  ).resolves.toBeUndefined()
  expect(handle).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})

it('strict:true + unknown type → throws (backstop path)', async () => {
  const registry = createJobRegistry<Env>()
  await expect(
    registry.dispatch({ tag: 'env' }, { type: 'missing', payload: {} }, { strict: true }),
  ).rejects.toThrow('unknown job type: missing')
})

it('schema rejects → ack-malformed path, handler not called', async () => {
  const registry = createJobRegistry<Env>()
  const handle = vi.fn()
  registry.register('bad', rejectSchema(), handle)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  await expect(
    registry.dispatch({ tag: 'env' }, { type: 'bad', payload: {} }),
  ).resolves.toBeUndefined()
  expect(handle).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})

it('TerminalJobError → onTerminalFailure fired, no throw; transient Error rethrows', async () => {
  const registry = createJobRegistry<Env>()
  const onFail = vi.fn()
  registry.register('term', okSchema(), async () => {
    throw new TerminalJobError('done')
  })
  registry.register('transient', okSchema(), async () => {
    throw new Error('retry me')
  })

  await expect(
    registry.dispatch({ tag: 'env' }, { type: 'term', payload: { n: 1 } }, { onTerminalFailure: onFail }),
  ).resolves.toBeUndefined()
  expect(onFail).toHaveBeenCalledWith(expect.any(TerminalJobError), { tag: 'env' }, {
    type: 'term',
    payload: { n: 1 },
  })

  await expect(
    registry.dispatch({ tag: 'env' }, { type: 'transient', payload: { n: 1 } }),
  ).rejects.toThrow('retry me')
})

it('idempotency: seen → skip handler; unseen → run + mark', async () => {
  const registry = createJobRegistry<Env>()
  const handle = vi.fn()
  registry.register('work', okSchema(), handle)

  const seenStore: IdempotencyStore = {
    seen: vi.fn(async () => true),
    mark: vi.fn(async () => {}),
  }
  await registry.dispatch(
    { tag: 'env' },
    { type: 'work', payload: { n: 1 } },
    { idempotency: { key: 'k1', store: seenStore } },
  )
  expect(handle).not.toHaveBeenCalled()
  expect(seenStore.mark).not.toHaveBeenCalled()

  const freshStore: IdempotencyStore = {
    seen: vi.fn(async () => false),
    mark: vi.fn(async () => {}),
  }
  await registry.dispatch(
    { tag: 'env' },
    { type: 'work', payload: { n: 2 } } satisfies JobEnvelope,
    { idempotency: { key: 'k2', store: freshStore } },
  )
  expect(handle).toHaveBeenCalledOnce()
  expect(freshStore.mark).toHaveBeenCalledWith('k2')
})

it('a payload that its schema refuses is reported with the reasons, and thrown when strict', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const registry = createJobRegistry<Env>()
  const handle = vi.fn()
  registry.register('bad', rejectSchema(), handle)
  const job = { type: 'bad', payload: {} }
  const onTerminalFailure = vi.fn()
  await registry.dispatch({ tag: 'env' }, job, { onTerminalFailure })
  expect(onTerminalFailure).toHaveBeenCalledExactlyOnceWith(expect.any(TerminalJobError), { tag: 'env' }, job)
  expect(onTerminalFailure.mock.calls[0]![0]).toMatchObject({ code: 'JOB_PAYLOAD_INVALID', cause: [{ message: 'invalid' }] })

  const strict = await registry.dispatch({ tag: 'env' }, job, { strict: true, onTerminalFailure }).then(() => null, (error: unknown) => error)
  expect(strict).toMatchObject({ message: 'malformed job payload for type bad', cause: [{ message: 'invalid' }] })
  // It is not over, so nothing may take it for a terminal failure.
  expect(strict).not.toBeInstanceOf(TerminalJobError)
  expect(onTerminalFailure).toHaveBeenCalledOnce()
  expect(handle).not.toHaveBeenCalled()
  warn.mockRestore()
})

it('a schema that answers with issues: undefined accepts the payload', async () => {
  const registry = createJobRegistry<Env>()
  const handle = vi.fn(async () => {})
  registry.register('fine', { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value, issues: undefined }) } }, handle)
  await registry.dispatch({ tag: 'env' }, { type: 'fine', payload: 1 })
  expect(handle).toHaveBeenCalledOnce()
})

it('the key is made from what the schema made of the payload, and each skip is logged', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const registry = createJobRegistry<Env>()
  const ran: unknown[] = []
  registry.register('mail', { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value: { orderId: (value as { order_id: string }).order_id } }) } }, async (_env, payload) => { ran.push(payload.orderId) })
  const keys = new Set<string>()
  const store: IdempotencyStore = { seen: async (key) => keys.has(key), mark: async (key) => { keys.add(key) } }
  const key = ({ type, payload }: JobEnvelope) => `${type}:${(payload as { orderId: string }).orderId}`
  for (const order_id of ['a', 'b', 'a']) await registry.dispatch({ tag: 'env' }, { type: 'mail', payload: { order_id } }, { idempotency: { key, store } })
  expect(ran).toEqual(['a', 'b'])
  expect(info).toHaveBeenCalledExactlyOnceWith('skipped a job of type mail: it has already run')
  info.mockRestore()
})

it('an async key function, from plain JavaScript, still gives each job its own key', async () => {
  const registry = createJobRegistry<Env>()
  const ran: number[] = []
  registry.register('mail', { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value: value as { n: number } }) } }, async (_env, { n }) => { ran.push(n) })
  const keys = new Set<string>()
  // A store that writes the key into a longer text, as most do.
  const store: IdempotencyStore = { seen: async (key) => keys.has(`job:${key}`), mark: async (key) => { keys.add(`job:${key}`) } }
  const key = (async ({ payload }: JobEnvelope) => `mail:${(payload as { n: number }).n}`) as never
  for (const n of [1, 2, 1]) await registry.dispatch({ tag: 'env' }, { type: 'mail', payload: { n } }, { idempotency: { key, store } })
  expect(ran).toEqual([1, 2])
  expect([...keys]).toEqual(['job:mail:1', 'job:mail:2'])
})

it('the key is made only from a payload that the schema accepts', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const registry = createJobRegistry<Env>()
  registry.register('bad', rejectSchema(), async () => {})
  const key = vi.fn(() => 'k')
  const store: IdempotencyStore = { seen: vi.fn(async () => false), mark: vi.fn(async () => {}) }
  await registry.dispatch({ tag: 'env' }, { type: 'bad', payload: null }, { idempotency: { key, store } })
  expect(key).not.toHaveBeenCalled()
  expect(store.seen).not.toHaveBeenCalled()
  warn.mockRestore()
})
