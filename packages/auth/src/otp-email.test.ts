import { sha256 } from '@openprim/util/crypto'
import { describe, expect, it } from 'vitest'
import type { MailMessage } from '@openprim/mail'
import { createOtpEmail, OtpAttemptsExceededError, OtpExpiredError, type OtpRecord } from './otp-email.js'
import type { RateLimit } from './types.js'

function memoryStore() {
  const map = new Map<string, OtpRecord>()
  return {
    async get(key: string) {
      return map.get(key) ?? null
    },
    async set(key: string, record: OtpRecord) {
      map.set(key, record)
    },
    async chargeAttempt(key: string, codeHash: string, maxAttempts: number) {
      const record = map.get(key)
      if (!record || record.codeHash !== codeHash || record.attempts >= maxAttempts) return false
      map.set(key, { ...record, attempts: record.attempts + 1 })
      return true
    },
    async consume(key: string, codeHash: string) {
      return map.get(key)?.codeHash === codeHash && map.delete(key)
    },
    _map: map,
  }
}

function setup(options: { maxAttempts?: number; rateLimit?: RateLimit } = {}) {
  const store = memoryStore()
  const sent: MailMessage[] = []
  const otp = createOtpEmail({
    mail: { async send(msg) { sent.push(structuredClone(msg)); return { id: '1', provider: 'fake' } } },
    store,
    from: 'noreply@example.com',
    ...options,
  })
  const issue = async (email: string) => {
    await otp.issueAndSend(email, { subject: 'x', text: '{{code}}' })
    return sent.at(-1)!.text!
  }
  return { store, sent, otp, issue }
}

describe('createOtpEmail', () => {
  it('gives a store the SHA-256 of a code, or the hash that the store makes', async () => {
    const plain = setup()
    const code = await plain.issue('ann@example.com')
    expect(plain.store._map.get('ann@example.com')?.codeHash).toBe(await sha256(code))
    for (const missing of [undefined, null]) await expect(plain.otp.verify('ann@example.com', missing as never)).resolves.toBe(false)
    await expect(plain.otp.verify('ann@example.com', code)).resolves.toBe(true)

    const own = setup()
    Object.assign(own.store, { hashOtp: async (key: string, given: string) => `${key}/${given}` })
    const second = await own.issue(' Ann@Example.com')
    expect(own.store._map.get('ann@example.com')?.codeHash).toBe(`ann@example.com/${second}`)
    await expect(own.otp.verify('ann@example.com', 'wrong')).resolves.toBe(false)
    await expect(own.otp.verify('ANN@example.com', second)).resolves.toBe(true)
  })

  it('compares no more than the allowed guesses when they arrive together', async () => {
    const { otp, issue } = setup({ maxAttempts: 5 })
    const code = await issue('race@example.com')
    const wrong = Array.from({ length: 200 }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'))
    const results = await Promise.allSettled([...wrong, code].map((guess) => otp.verify('race@example.com', guess)))
    const compared = results.filter((r) => r.status === 'fulfilled')
    expect(compared).toHaveLength(5)
    expect(compared.every((r) => r.value === false)).toBe(true)
    expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason instanceof OtpAttemptsExceededError)).toBe(true)
  })

  it('accepts a code once when it is submitted twice at the same moment', async () => {
    const { otp, issue } = setup()
    const code = await issue('twice@example.com')
    const results = await Promise.all([otp.verify('twice@example.com', code), otp.verify('twice@example.com', code)])
    expect(results.sort()).toEqual([false, true])
  })

  it('treats every spelling of an address as one, for the limit, the code and the mail', async () => {
    const seen = new Set<string>()
    const { otp, issue, sent, store } = setup({
      rateLimit: { limit: async ({ key }) => ({ success: !seen.has(key) && Boolean(seen.add(key)) }) },
    })
    const code = await issue(' Victim@Example.com ')
    expect(sent[0]!.to).toBe('victim@example.com')
    await expect(otp.verify('victim@example.com', 'wrong')).resolves.toBe(false)
    await expect(issue('vIctim@example.com')).rejects.toMatchObject({ message: 'rate limited', publicError: { code: 'RATE_LIMITED', status: 429 } })
    expect(store._map.get('victim@example.com')?.attempts).toBe(1)
    await expect(otp.verify('VICTIM@example.com', code)).resolves.toBe(true)
  })

  it.each(['x <victim@example.com>', 'a@example.com, b@example.com', 'a@b@example.com', 'a@b..c', 'a@b_c.com', 'nobody', ''])('refuses %j as an address', async (email) => {
    const { otp, issue, sent, store } = setup()
    await expect(issue(email)).rejects.toMatchObject({
      message: 'invalid email address', field: 'email', publicError: { code: 'OTP_EMAIL_INVALID', status: 422 },
    })
    await expect(otp.verify(email, '000000')).resolves.toBe(false)
    expect(store._map.size).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it.each([
    ['from', 'noreply@example.com\r\nBcc: other@example.com', 'Your code'],
    ['subject', 'noreply@example.com', 'Your code\r\nBcc: other@example.com'],
  ])('refuses a line break in %s before a code is stored or sent', async (field, from, subject) => {
    const sent: unknown[] = []
    const store = memoryStore()
    const otp = createOtpEmail({ mail: { async send(message) { sent.push(message) } }, store, from })
    await expect(otp.issueAndSend('ann@example.com', { subject, text: '{{code}}' })).rejects.toMatchObject({ name: 'MailValidationError', field })
    expect(store._map.size).toBe(0)
    expect(sent).toEqual([])
  })

  it('verifies a code once within TTL', async () => {
    const store = memoryStore()
    let captured: MailMessage | undefined
    const otp = createOtpEmail({
      mail: {
        async send(msg) {
          captured = structuredClone(msg)
          return { id: '1', provider: 'fake' }
        },
      },
      store,
      from: 'noreply@example.com',
      ttlMs: 60_000,
    })

    await otp.issueAndSend('user@example.com', {
      subject: 'Code',
      text: 'Your code is {{code}}',
    })
    const match = captured?.text?.match(/\d{6}/)
    expect(match).toBeTruthy()
    await expect(otp.verify('user@example.com', match![0]!)).resolves.toBe(true)
    await expect(otp.verify('user@example.com', match![0]!)).resolves.toBe(false)
  })

  it('rejects expired codes', async () => {
    const store = memoryStore()
    const otp = createOtpEmail({
      mail: { async send() { return { id: '1', provider: 'fake' } } },
      store,
      from: 'noreply@example.com',
      ttlMs: 1,
    })
    await otp.issueAndSend('exp@example.com', { subject: 'x', text: '{{code}}' })
    const record = await store.get('exp@example.com')
    if (record) record.expiresAt = Date.now() - 1
    await store.set('exp@example.com', record!)
    const code = '000000'
    await expect(otp.verify('exp@example.com', code)).rejects.toBeInstanceOf(OtpExpiredError)
  })

  it('rejects after attempt cap', async () => {
    const store = memoryStore()
    const otp = createOtpEmail({
      mail: { async send() { return { id: '1', provider: 'fake' } } },
      store,
      from: 'noreply@example.com',
      maxAttempts: 2,
    })
    await otp.issueAndSend('cap@example.com', { subject: 'x', text: '{{code}}' })
    await expect(otp.verify('cap@example.com', '000000')).resolves.toBe(false)
    await expect(otp.verify('cap@example.com', '000001')).resolves.toBe(false)
    await expect(otp.verify('cap@example.com', '000002')).rejects.toBeInstanceOf(
      OtpAttemptsExceededError,
    )
  })

  it('charges the attempt BEFORE comparing — charge failure blocks even a correct code (fail-closed)', async () => {
    const store = memoryStore()
    let captured: MailMessage | undefined
    const otp = createOtpEmail({
      mail: {
        async send(msg) {
          captured = structuredClone(msg)
          return { id: '1', provider: 'fake' }
        },
      },
      store,
      from: 'noreply@example.com',
    })
    await otp.issueAndSend('pre@example.com', { subject: 'x', text: '{{code}}' })
    const code = captured?.text?.match(/\d{6}/)![0]!

    store.chargeAttempt = async () => {
      throw new Error('store down')
    }
    await expect(otp.verify('pre@example.com', code)).rejects.toThrow('store down')
  })

  it('a wrong guess persists the attempt count', async () => {
    const store = memoryStore()
    const otp = createOtpEmail({
      mail: { async send() { return { id: '1', provider: 'fake' } } },
      store,
      from: 'noreply@example.com',
    })
    await otp.issueAndSend('count@example.com', { subject: 'x', text: '{{code}}' })
    await expect(otp.verify('count@example.com', '999999')).resolves.toBe(false)
    expect(store._map.get('count@example.com')?.attempts).toBe(1)
  })
})
