import { it, expect, vi } from 'vitest'
import {
  createJobRegistry,
  TerminalJobError,
  type IdempotencyStore,
  type JobEnvelope,
  type QueueBatch,
  type QueueMessage,
} from './index.js'
import { consume, enqueue, resolveQueue } from './cf-queues.js'

function memoryStore() {
  const keys = new Set<string>()
  return { keys, seen: async (key: string) => keys.has(key), mark: async (key: string) => { keys.add(key) } }
}

type Env = Record<string, never>

function okSchema() {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => ({ value: value as { n: number } }),
    },
  }
}

let messages = 0
function fakeMessage(body: JobEnvelope, id = `message-${++messages}`): QueueMessage<JobEnvelope> {
  return {
    id,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: vi.fn(),
    retry: vi.fn(),
  }
}

function fakeBatch(...messages: QueueMessage<JobEnvelope>[]): QueueBatch<JobEnvelope> {
  return {
    queue: 'test-queue',
    messages,
    retryAll: vi.fn(),
    ackAll: vi.fn(),
  }
}

it('enqueue sends body via queue.send', async () => {
  const send = vi.fn(async () => {})
  await enqueue({ send }, { type: 'x', payload: { n: 1 } })
  expect(send).toHaveBeenCalledWith({ type: 'x', payload: { n: 1 } })
})

it('resolveQueue returns binding by name', () => {
  const q = { send: vi.fn() }
  expect(resolveQueue({ mail: q }, 'mail')).toBe(q)
  expect(() => resolveQueue({}, 'missing')).toThrow('queue binding not found')
})

it('consume acks on successful dispatch', async () => {
  const registry = createJobRegistry<Env>()
  registry.register('ok', okSchema(), async () => {})
  const msg = fakeMessage({ type: 'ok', payload: { n: 1 } })
  await consume(registry, fakeBatch(msg), {})
  expect(msg.ack).toHaveBeenCalledOnce()
  expect(msg.retry).not.toHaveBeenCalled()
})

it('consume retries on transient throw', async () => {
  const registry = createJobRegistry<Env>()
  registry.register('boom', okSchema(), async () => {
    throw new Error('transient')
  })
  const msg = fakeMessage({ type: 'boom', payload: { n: 1 } })
  await consume(registry, fakeBatch(msg), {})
  expect(msg.retry).toHaveBeenCalledOnce()
  expect(msg.ack).not.toHaveBeenCalled()
})

it('consume acks on TerminalJobError and malformed payload', async () => {
  const registry = createJobRegistry<Env>()
  const onFail = vi.fn()
  registry.register('term', okSchema(), async () => {
    throw new TerminalJobError('terminal')
  })
  registry.register('bad', {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: () => ({ issues: [{ message: 'bad' }] }),
    },
  }, async () => {})

  const termMsg = fakeMessage({ type: 'term', payload: { n: 1 } })
  await consume(registry, fakeBatch(termMsg), {}, { onTerminalFailure: onFail })
  expect(termMsg.ack).toHaveBeenCalledOnce()
  expect(onFail).toHaveBeenCalled()

  const badMsg = fakeMessage({ type: 'bad', payload: {} })
  await consume(registry, fakeBatch(badMsg), {})
  expect(badMsg.ack).toHaveBeenCalledOnce()
  expect(badMsg.retry).not.toHaveBeenCalled()
})

it('one text as the key, from plain JavaScript, runs every message of the batch, and a message that comes again only once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const idempotency = (store: IdempotencyStore) => ({ key: 'mail' as never, store })
  const registry = createJobRegistry<Env>()
  const ran: number[] = []
  registry.register('mail', okSchema(), async (_env, { n }) => { ran.push(n) })
  const store = memoryStore()
  const batch = fakeBatch(...[1, 2, 3].map((n) => fakeMessage({ type: 'mail', payload: { n } })))
  await consume(registry, batch, {}, { idempotency: idempotency(store) })
  expect(ran).toEqual([1, 2, 3])
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('consume adds the ID'))
  expect([...store.keys]).toEqual(batch.messages.map(({ id }) => `mail:${id}`))
  await consume(registry, fakeBatch(batch.messages[1]!, fakeMessage({ type: 'mail', payload: { n: 4 } })), {}, { idempotency: idempotency(store) })
  expect(ran).toEqual([1, 2, 3, 4])
  for (const message of batch.messages) expect(message.ack).toHaveBeenCalled()
  warn.mockRestore()
})

it('a function makes the key from the job, so the same job in two messages runs once', async () => {
  const registry = createJobRegistry<Env>()
  const ran: number[] = []
  registry.register('mail', okSchema(), async (_env, { n }) => { ran.push(n) })
  const store = memoryStore()
  const key = ({ type, payload }: JobEnvelope) => {
    const { n } = payload as { n: number }
    if (n === 9) throw new Error('no key')
    return n === 0 ? undefined : `${type}:${n}`
  }
  const batch = fakeBatch(...[1, 1, 9, 2, 0, 0].map((n) => fakeMessage({ type: 'mail', payload: { n } })))
  await consume(registry, batch, {}, { idempotency: { key, store } })
  // Without an answer a job is never skipped, and one whose key fails goes back to the queue.
  expect(ran).toEqual([1, 2, 0, 0])
  expect([...store.keys]).toEqual(['mail:1', 'mail:2'])
  expect(batch.messages.map((message) => vi.mocked(message.retry).mock.calls.length)).toEqual([0, 0, 1, 0, 0, 0])
  expect(batch.messages.map((message) => vi.mocked(message.ack).mock.calls.length)).toEqual([1, 1, 0, 1, 1, 1])
})

it('the key gets the ID of the message', async () => {
  const registry = createJobRegistry<Env>()
  registry.register('mail', okSchema(), async () => {})
  const store = memoryStore()
  await consume(registry, fakeBatch(fakeMessage({ type: 'mail', payload: { n: 1 } }, 'm-1')), {}, { idempotency: { key: (job, id) => `${job.type}/${id}`, store } })
  expect([...store.keys]).toEqual(['mail/m-1'])
})

it('a job that fails is logged with its type and ID, and without what the error says', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const registry = createJobRegistry<Env>()
  registry.register('mail', okSchema(), async () => { throw new TypeError('no mail to ann@example.com') })
  registry.register('call', okSchema(), async () => { throw new TerminalJobError('ann@example.com is gone') })
  const batch = fakeBatch(
    fakeMessage({ type: 'mail', payload: { n: 1 } }, 'm-1'),
    fakeMessage({ type: 'call', payload: { n: 2 } }, 'm-2'),
    fakeMessage(null as never, 'm-3'),
  )
  await consume(registry, batch, {})
  expect(error.mock.calls).toEqual([
    ['a job of type mail (m-1) failed and goes back to the queue: TypeError'],
    ['a job of type undefined (m-3) failed and goes back to the queue: TypeError'],
  ])
  expect(warn.mock.calls).toEqual([['a job of type call (m-2) failed and is not tried again']])
  expect(batch.messages.map(({ ack }) => vi.mocked(ack).mock.calls.length)).toEqual([0, 1, 0])
  error.mockRestore()
  warn.mockRestore()
})

it('a job that no handler can take is reported and acknowledged, or goes back to the queue when strict', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const registry = createJobRegistry<Env>()
  registry.register('bad', { '~standard': { version: 1 as const, vendor: 'test', validate: () => ({ issues: [{ message: 'got "ann@example.com"', path: ['to', 'ann@example.com'] }] }) } }, async () => {})
  const bodies: JobEnvelope[] = [{ type: 'bad', payload: { n: 'x' } }, { type: 'nobody', payload: {} }]

  const onTerminalFailure = vi.fn()
  const loose = fakeBatch(...bodies.map((body) => fakeMessage(body)))
  await consume(registry, loose, {}, { onTerminalFailure })
  expect(onTerminalFailure.mock.calls.map(([error, , job]) => [error.code, job])).toEqual([
    ['JOB_PAYLOAD_INVALID', bodies[0]], ['JOB_TYPE_UNKNOWN', bodies[1]],
  ])
  for (const message of loose.messages) expect([message.ack, message.retry].map((called) => vi.mocked(called).mock.calls.length)).toEqual([1, 0])

  const strict = fakeBatch(...bodies.map((body, i) => fakeMessage(body, `m-${i}`)))
  await consume(registry, strict, {}, { strict: true, onTerminalFailure })
  expect(onTerminalFailure).toHaveBeenCalledTimes(2)
  // Twice loose and twice strict: the queue may give a job up in the end, and then the log is the only trace of it.
  expect(warn).toHaveBeenCalledTimes(4)
  expect(warn.mock.calls.slice(2)).toEqual([['malformed job payload for type bad (m-0): to'], ['unknown job type: nobody (m-1)']])
  error.mockRestore()
  for (const message of strict.messages) expect([message.ack, message.retry].map((called) => vi.mocked(called).mock.calls.length)).toEqual([0, 1])
  warn.mockRestore()
})
