import { describe, expect, it, vi } from 'vitest'
import { publicError } from './errors.js'
import { limitVisitors, networkOf, RateLimitedError } from './rate-limit.js'

describe('networkOf', () => {
  it.each([
    ['192.0.2.7', '192.0.2.7'],
    [' 192.0.2.7 ', '192.0.2.7'],
    ['192.0.2.7:51234', '192.0.2.7'],
    ['::ffff:192.0.2.7', '192.0.2.7'],
    ['::ffff:c000:207', '192.0.2.7'],
    ['[::ffff:192.0.2.7]:51234', '192.0.2.7'],
    ['::FFFF:0:192.0.2.7', '192.0.2.7'],
    ['64:ff9b::192.0.2.7', '192.0.2.7'],
    ['0064:ff9b:0:0:0:0:c000:0207', '192.0.2.7'],
    ['64:ff9b:1::1', '64:ff9b:1:0::/64'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['[2001:db8:1:2::9]:443', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:0:0:1::', '2001:db8:0:0::/64'],
    ['2001:db8:0:1::1', '2001:db8:0:1::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::', '0:0:0:0::/64'],
  ])('counts %s as %s', (ip, network) => {
    expect(networkOf(ip)).toBe(network)
  })

  it.each(['', 'unknown', '256.0.2.7', '1.2.3', '192.0.2.7, 198.51.100.1', '2001:db8::1::2', '2001:db8:1:2:3:4:5:6:7', '1:2', '[::1', '::1]/x[', 'example.com', '::1#'])('does not take %j for an address', (text) => {
    expect(networkOf(text)).toBeNull()
  })
})

describe('limitVisitors', () => {
  const from = (ip?: string) => ({ headers: new Headers(ip === undefined ? {} : { 'x-visitor': ip }) })
  const setup = (most: number) => {
    const counts = new Map<string, number>()
    const limit = vi.fn(async ({ key }: { key: string }) => {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      return { success: counts.get(key)! <= most }
    })
    return { limit, visitors: limitVisitors({ limit }, (request) => request.headers.get('x-visitor')) }
  }

  it('counts all addresses of one network together, and other networks and other things on their own', async () => {
    const { visitors } = setup(2)
    await visitors.check(from('2001:db8:1:2::1'), 'contact')
    await visitors.check(from('2001:db8:1:2:ffff::9'), 'contact')
    const refused: unknown = await visitors.check(from('2001:db8:1:2::3'), 'contact').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(RateLimitedError)
    expect(publicError(refused)).toEqual({ code: 'RATE_LIMITED', status: 429, fields: [] })
    await visitors.check(from('2001:db8:1:3::1'), 'contact')
    await visitors.check(from('2001:db8:1:2::1'), 'sign-in')
  })

  it('counts visitors without an address together, so that a wrong header does not switch the limit off', async () => {
    const { visitors, limit } = setup(2)
    await visitors.check(from(), 'contact')
    await visitors.check(from('made up'), 'contact')
    await expect(visitors.check(from('made up again'), 'contact')).rejects.toBeInstanceOf(RateLimitedError)
    expect(new Set(limit.mock.calls.map(([{ key }]) => key))).toEqual(new Set(['contact:visitor:unknown']))
  })

  it('passes an error of the limiter on, and refuses settings that count nothing', async () => {
    const away = new Error('away')
    await expect(limitVisitors({ limit: async () => { throw away } }, () => '192.0.2.7').check(from(), 'contact')).rejects.toBe(away)
    expect(() => limitVisitors(undefined as never, () => null)).toThrow(TypeError)
    expect(() => limitVisitors({ limit: async () => ({ success: true }) }, undefined as never)).toThrow(TypeError)
  })
})
