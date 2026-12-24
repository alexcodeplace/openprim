import type { StandardSchemaV1 } from '@standard-schema/spec'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { consume, type JobEnvelope, type QueueMessage } from './cf-queues.js'
import { defineJobs, TerminalJobError } from './index.js'

const schema: StandardSchemaV1<{ n: number }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => typeof (value as { n?: unknown } | undefined)?.n === 'number'
      ? { value: value as { n: number } }
      : { issues: [{ message: 'n of ann@example.com is not a number', path: ['n'] }] },
  },
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

let messages = 0
function message(body: unknown, id = `message-${++messages}`) {
  return { id, body, attempts: 1, ack: vi.fn(), retry: vi.fn() } satisfies QueueMessage
}
const batch = (...sent: QueueMessage[]) => ({ messages: sent })
/** What the queue heard about each message. */
const answers = (sent: ReturnType<typeof message>[]) => sent.map(({ ack, retry }) => [...ack.mock.calls.map(() => 'done'), ...retry.mock.calls.map(([options]) => options ?? 'again')])

function recorder() {
  const ran: number[] = []
  return { ran, handlers: defineJobs({ mail: { schema, run: ({ n }) => { ran.push(n) } } }) }
}

function memoryStore() {
  const keys = new Set<string>()
  return { keys, seen: async (key: string) => keys.has(key), mark: async (key: string) => { keys.add(key) } }
}

it('runs every message, and says which ones are done', async () => {
  const seen: unknown[] = []
  const handlers = defineJobs({
    works: { schema, run: (data, job) => { seen.push(data, job) } },
    fails: { schema, run: async () => { throw new Error('ann@example.com is away') } },
  })
  const sent = [message({ type: 'fails', payload: { n: 1 } }), message({ type: 'works', payload: { n: 2 } }, 'second')]
  await consume(handlers, batch(...sent))
  expect(answers(sent)).toEqual([['again'], ['done']])
  expect(seen).toEqual([{ n: 2 }, { id: 'second', type: 'works', attempt: 1 }])
  // The message of an error can hold personal data, so the log has only its name.
  expect(vi.mocked(console.error).mock.calls).toEqual([[`the job fails (${sent[0]!.id}) failed: Error`]])
})

it('gives a job back to the queue when nobody knows its type or its data does not fit', async () => {
  const { handlers, ran } = recorder()
  const onError = vi.fn()
  const sent = [{ type: 'unknown', payload: {} }, { type: 'mail', payload: { n: 'x' } }, { type: 'toString', payload: {} }, null, 'text'].map((body) => message(body))
  await consume(handlers, batch(...sent), { onError })
  expect(answers(sent)).toEqual(sent.map(() => ['again']))
  expect(ran).toEqual([])
  expect(onError.mock.calls.map(([error, job]) => [(error as { code: string }).code, (job as { final: boolean }).final])).toEqual([
    ['JOB_TYPE_UNKNOWN', false], ['JOB_PAYLOAD_INVALID', false], ['JOB_TYPE_UNKNOWN', false], ['JOB_TYPE_UNKNOWN', false], ['JOB_TYPE_UNKNOWN', false],
  ])
  await consume(handlers, batch(message({ type: 'mail', payload: { n: 'x' } }, 'broken')))
  expect(console.error).toHaveBeenLastCalledWith('the job mail (broken) failed: the data does not fit: n')
})

it('ends a job when its handler says that another try can not help', async () => {
  const onError = vi.fn(() => { throw new Error('the reporter is away') })
  const sent = message({ type: 'mail', payload: { n: 1 } })
  await consume(defineJobs({ mail: { schema, run: () => { throw new TerminalJobError('gone') } } }), batch(sent), { onError })
  expect(answers([sent])).toEqual([['done']])
  expect(onError).toHaveBeenCalledWith(expect.any(TerminalJobError), { id: sent.id, type: 'mail', attempt: 1, final: true })
})

it('ends a job whose handler returns something else, such as the answer of a provider', async () => {
  const sent = message({ type: 'mail', payload: { n: 1 } })
  await consume(defineJobs({ mail: { schema, run: () => ({ id: 'mail-1' }) as never } }), batch(sent))
  expect(answers([sent])).toEqual([['done']])
})

it('sends a job later when its handler asks for it, within what the queue can do', async () => {
  const at = [30_000, -5_000, 40 * 60 * 60_000]
  const sent = at.map((_, n) => message({ type: 'mail', payload: { n } }))
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    await consume(defineJobs({ mail: { schema, run: ({ n }) => ({ again: new Date(Date.now() + at[n]!) }) } }), batch(...sent))
  } finally {
    vi.useRealTimers()
  }
  expect(answers(sent)).toEqual([[{ delaySeconds: 30 }], [{ delaySeconds: 0 }], [{ delaySeconds: 43_200 }]])
})

it('runs a job once when it has a key, also in two messages', async () => {
  const { handlers, ran } = recorder()
  const store = memoryStore()
  const key = ({ type, payload }: JobEnvelope) => {
    const { n } = payload as { n: number }
    if (n === 9) throw new Error('no key')
    return n === 0 ? undefined : `${type}:${n}`
  }
  const sent = [1, 1, 9, 2, 0, 0].map((n) => message({ type: 'mail', payload: { n } }))
  await consume(handlers, batch(...sent), { idempotency: { key, store } })
  // Without an answer a job is never skipped, and one whose key fails goes back to the queue.
  expect(ran).toEqual([1, 2, 0, 0])
  expect([...store.keys]).toEqual(['mail:1', 'mail:2'])
  expect(answers(sent)).toEqual([['done'], ['done'], ['again'], ['done'], ['done'], ['done']])
})

it('skips a message that comes again, by its ID', async () => {
  const { handlers, ran } = recorder()
  const options = { idempotency: { key: (_job: JobEnvelope, id: string) => id, store: memoryStore() } }
  await consume(handlers, batch(message({ type: 'mail', payload: { n: 1 } }, 'a'), message({ type: 'mail', payload: { n: 1 } }, 'b')), options)
  await consume(handlers, batch(message({ type: 'mail', payload: { n: 1 } }, 'a')), options)
  expect(ran).toEqual([1, 1])
})
