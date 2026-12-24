import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createVisitCounter } from './counter.js'
import { visitHandler, type VisitHandlerOptions } from './http.js'
import { markPage } from './mark.js'
import { pushSchema, visitsCounts } from './schema.js'
import { bothDatabases, daysOf, type TestDb } from './test-kit.js'

const secret = 'a secret for the tests'
const url = 'https://example.com/api/visit'
const post = (body: BodyInit | null, headers?: HeadersInit) => new Request(url, { method: 'POST', body, headers })
const mark = (await markPage(secret, '/search', { missedSearch: 'red shoes' }))!
const report = { ...mark, arrived: true, from: 'news.example' }

afterEach(() => { vi.restoreAllMocks() })

/** A handler whose database nobody may open, unless a test gives one. */
function handler(options: Partial<VisitHandlerOptions> = {}) {
  const count = vi.fn(), db = vi.fn((): TestDb => { throw new Error('nobody may ask for the database') })
  return { count, db, handle: visitHandler({ counter: { count }, secret, db, waitUntil: () => {}, ...options }) }
}

async function expectRefused(request: Request, status: number, code: string) {
  const { count, db, handle } = handler()
  const answer = await handle(request)
  expect(answer.status).toBe(status)
  expect(await answer.json()).toMatchObject({ error: { code } })
  expect(answer.headers.get('cache-control')).toBe('no-store')
  expect(count).not.toHaveBeenCalled()
  expect(db).not.toHaveBeenCalled()
  return answer
}

it('counts a report with a mark of this site and answers with nothing', async () => {
  const db = {} as TestDb, waitUntil = () => {}
  const { count, handle } = handler({ db: () => db, waitUntil })
  const answer = await handle(post(JSON.stringify(report)))
  expect([answer.status, await answer.text(), answer.headers.get('cache-control')]).toEqual([204, '', 'no-store'])
  expect(count.mock.calls).toEqual([[expect.objectContaining({ page: '/search', missed: 'red shoes', arrived: true, from: 'news.example' }), { db, waitUntil }]])
})

it.each([
  ['another page', { page: '/made-up' }],
  ['another search', { missed: 'made up' }],
  ['no search', { missed: undefined }],
  ['another signature', { key: 'made-up' }],
  ['an empty signature', { key: '' }],
])('refuses a mark with %s, without the database', async (_what, change) => {
  await expectRefused(post(JSON.stringify({ ...report, ...change })), 400, 'VISIT_MARK_INVALID')
})

it('refuses a mark that was made with another secret', async () => {
  const other = await markPage('another secret', '/search', { missedSearch: 'red shoes' })
  await expectRefused(post(JSON.stringify({ ...report, ...other })), 400, 'VISIT_MARK_INVALID')
})

it.each([
  ['no body', null],
  ['text', 'hello'],
  ['a list', '[]'],
  ['null', 'null'],
  ['no page', JSON.stringify({ ...report, page: undefined })],
  ['no signature', JSON.stringify({ ...report, key: undefined })],
  ['a search that is no text', JSON.stringify({ ...report, missed: null })],
  ['an origin that is no text', JSON.stringify({ ...report, from: ['news.example'] })],
  ['an arrival that is neither yes nor no', JSON.stringify({ ...report, arrived: 'yes' })],
  ['bytes that are no text', new Uint8Array([0x22, 0xff, 0x22])],
])('refuses %s', async (_what, body) => {
  await expectRefused(post(body), 400, 'INVALID_REQUEST')
})

describe('the size of a body', () => {
  it('can be 4 KB and not one byte more', async () => {
    const { count, handle } = handler({ db: () => ({}) as TestDb })
    const full = JSON.stringify(report).padEnd(4096)
    expect((await handle(post(full))).status).toBe(204)
    expect(count).toHaveBeenCalledTimes(1)
    await expectRefused(post(`${full} `), 413, 'TOO_BIG')
  })

  it('is counted in bytes', async () => {
    const body = JSON.stringify({ ...report, from: 'é'.repeat(3000) })
    expect(body.length).toBeLessThan(4096)
    await expectRefused(post(body), 413, 'TOO_BIG')
  })

  it('is not read to its end when it is too large', async () => {
    let sent = 0
    const cancel = vi.fn()
    const endless = new ReadableStream<Uint8Array>({ pull(controller) { sent += 1; controller.enqueue(new Uint8Array(1024)) }, cancel })
    await expectRefused(new Request(url, { method: 'POST', body: endless, duplex: 'half' } as RequestInit), 413, 'TOO_BIG')
    expect(cancel).toHaveBeenCalled()
    expect(sent).toBeLessThan(10)
  })
})

it('takes only a POST', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const answer = await expectRefused(new Request(url, { method }), 405, 'METHOD_NOT_ALLOWED')
    expect(answer.headers.get('allow')).toBe('POST')
  }
})

it('tells nobody why your database can not be opened', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { handle } = handler({ db: () => { throw new Error('password of the database') } })
  const answer = await handle(post(JSON.stringify(report)))
  expect(answer.status).toBe(500)
  expect(await answer.text()).not.toContain('password')
  expect(log).toHaveBeenCalledTimes(1)
})

it('does not start without a secret', () => {
  expect(() => handler({ secret: '' })).toThrow(TypeError)
})

describe.each(await bothDatabases())('a visit on %s', (_name, { db, teardown }) => {
  beforeAll(() => pushSchema(db))
  afterAll(() => teardown())

  it('leaves sums, and nothing about the visitor in the tables or the log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name))
    const work: Promise<void>[] = []
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    const handle = visitHandler({ counter, secret, db: () => db, waitUntil: (writing) => { work.push(writing) } })
    const answer = await handle(post(JSON.stringify({ ...report, visitor: 'visitor-7' }), {
      cookie: 'session=visitor-7',
      'user-agent': 'Browser of visitor-7',
      'x-forwarded-for': '203.0.113.7',
      referer: 'https://example.com/search?mail=ada@example.test',
    }))
    expect(answer.status).toBe(204)
    expect(answer.headers.has('set-cookie')).toBe(false)
    await Promise.all(work)

    const day = expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as string
    expect(await daysOf(db)).toEqual([{ day, views: 1, visits: 1, details: 3 }])
    expect((await db.select().from(visitsCounts)).sort((a, b) => (a.kind < b.kind ? -1 : 1))).toEqual([
      { kind: 'page', day, name: '/search', amount: 1 },
      { kind: 'search', day, name: 'red shoes', amount: 1 },
      { kind: 'source', day, name: 'news.example', amount: 1 },
    ])
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })
})
