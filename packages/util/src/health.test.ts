import { afterEach, describe, expect, it, vi } from 'vitest'
import { aggregateHealth, handleHealth, type HealthCheck } from './health.js'

const check = (name: string, run: HealthCheck['check'] = async () => undefined): HealthCheck => ({ name, check: run })
const secret = 'postgres://user:hunter2@db.internal/prod'

afterEach(() => { vi.useRealTimers() })

describe('aggregateHealth', () => {
  it('is as well as the worst of its checks', async () => {
    const slow = check('cache', async () => ({ status: 'degraded', detail: 'slow' }))
    const broken = check('mail', async () => ({ status: 'down', detail: 'no key' }))
    await expect(aggregateHealth([])).resolves.toEqual({ status: 'ok', checks: [] })
    await expect(aggregateHealth([check('db')])).resolves.toEqual({ status: 'ok', checks: [{ name: 'db', status: 'ok', latencyMs: expect.any(Number) }] })
    await expect(aggregateHealth([check('db'), slow])).resolves.toMatchObject({ status: 'degraded', checks: [{ status: 'ok' }, { status: 'degraded', detail: 'slow' }] })
    await expect(aggregateHealth([slow, broken])).resolves.toMatchObject({ status: 'down', checks: [{ name: 'cache' }, { name: 'mail', detail: 'no key' }] })
  })

  it.each<[string, HealthCheck['check']]>([
    ['rejects', async () => { throw new Error(secret) }],
    ['throws before it gives a promise', () => { throw new Error(secret) }],
    ['rejects with a text', async () => { throw secret }],
  ])('says that a check is down when it %s, and does not repeat the error', async (_name, run) => {
    const health = await aggregateHealth([check('db', run), check('cache')])
    expect(health).toMatchObject({ status: 'down', checks: [{ name: 'db', status: 'down', detail: 'check failed' }, { name: 'cache', status: 'ok' }] })
    expect(JSON.stringify(health)).not.toContain('hunter2')
  })

  it('takes a check that is an object of a class', async () => {
    class Search implements HealthCheck {
      readonly name = 'search'
      #address = 'search.internal'
      async check() { if (!this.#address) throw new Error('no address') }
    }
    await expect(aggregateHealth([new Search()])).resolves.toMatchObject({ status: 'ok', checks: [{ name: 'search' }] })
  })

  it('does not wait forever', async () => {
    vi.useFakeTimers()
    const health = aggregateHealth([check('db', () => new Promise(() => undefined)), check('cache')], { timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(100)
    await expect(health).resolves.toMatchObject({ status: 'down', checks: [{ detail: 'no answer in time', latencyMs: 100 }, { status: 'ok' }] })
    expect(vi.getTimerCount()).toBe(0)
  })
})

it.each([['ok', 200], ['degraded', 200], ['down', 503]] as const)('answers a monitor with %s and %i', async (status, code) => {
  const response = await handleHealth([check('db', async () => ({ status }))])
  expect(response.status).toBe(code)
  expect(response.headers.get('cache-control')).toBe('no-store')
  await expect(response.json()).resolves.toMatchObject({ status, checks: [{ name: 'db', status }] })
})
