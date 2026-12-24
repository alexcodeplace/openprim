import { describe, it, expect } from 'vitest'
import { hashIp, evaluateFingerprint } from './fingerprint.js'

describe('hashIp', () => {
  it('same input+secret yields stable 16-char hex hash', async () => {
    const a = await hashIp('203.0.113.7', '2026-06-17', 'test-pii-key')
    const b = await hashIp('203.0.113.7', '2026-06-17', 'test-pii-key')
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{16}$/)
  })

  it('different secret yields different hash', async () => {
    const a = await hashIp('203.0.113.7', '2026-06-17', 'secret-a')
    const b = await hashIp('203.0.113.7', '2026-06-17', 'secret-b')
    expect(a).not.toBe(b)
  })

  it('counts an IPv6 address by its network, and an IPv4 address as it is', async () => {
    const hash = (ip: string) => hashIp(ip, '2026-06-17', 'test-pii-key')
    const home = await hash('2001:db8:1:2::1')
    expect(await hash('2001:0DB8:1:2:aaaa:bbbb:cccc:dddd')).toBe(home)
    expect(await hash('2001:db8:1:3::1')).not.toBe(home)
    expect(await hash('203.0.113.8')).not.toBe(await hash('203.0.113.7'))
    expect(await hash('::ffff:203.0.113.7')).toBe(await hash('203.0.113.7'))
  })
})

describe('evaluateFingerprint', () => {
  it('malformed hash: pass through without blocking', () => {
    expect(evaluateFingerprint('not-a-valid-hash')).toEqual({
      isSuspicious: false,
      codes: [],
      setCookie: true,
    })
  })

  it('well-formed 16-char hex: pass', () => {
    expect(evaluateFingerprint('deadbeefcafebabe')).toEqual({
      isSuspicious: false,
      codes: [],
      setCookie: true,
    })
  })
})
