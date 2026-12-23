import type { MailMessage } from '@openprim/mail'
import type { TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { createD1Client, type PortableQuerier } from '@openprim/db/sqlite/d1'
import { hashToken } from '@openprim/util/tokens'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOtpEmail, OtpAttemptsExceededError, OtpExpiredError, type OtpStore } from '../otp-email.js'
import { dbOtpStore, otpCodes, otpSchema, pushSchema, type OtpSchema } from './db.js'

const SECRET = 'fixture-only secret with 32 characters'

async function postgres() {
  const db = createPgliteClient({ schema: otpSchema })
  return { db: db as PortableQuerier<OtpSchema>, stop: async () => { await db.$client.close() } }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: otpSchema }) as PortableQuerier<OtpSchema>, stop }
}

describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)('codes by email, kept in %s', (_name, start) => {
  let db: PortableQuerier<OtpSchema>
  let stop: () => Promise<void>
  beforeAll(async () => {
    ({ db, stop } = await start())
    await pushSchema(db)
    await pushSchema(db) // can run again
  }, 60_000)
  const rows = () => (db as TransactionalDatabase<OtpSchema>).select().from(otpCodes)
  beforeEach(async () => { await (db as TransactionalDatabase<OtpSchema>).delete(otpCodes) })
  afterEach(() => { vi.useRealTimers() })
  afterAll(() => stop())

  function setup(store: OtpStore = dbOtpStore(db, { secret: SECRET })) {
    const sent: MailMessage[] = []
    const otp = createOtpEmail({
      mail: { async send(message) { sent.push(message); return { id: '1', provider: 'fake' } } },
      store, from: 'noreply@example.com', maxAttempts: 3,
    })
    const issue = async (email: string) => {
      await otp.issueAndSend(email, { subject: 'Your code', text: '{{code}}' })
      return sent.at(-1)!.text!
    }
    return { otp, issue }
  }
  const another = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

  it('works once, also when it is sent twice at the same moment, and keeps no code', async () => {
    const { otp, issue } = setup()
    const code = await issue('Ann@Example.com')
    expect(await rows()).toMatchObject([{ key: 'ann@example.com', attempts: 0, expiresAt: expect.any(Date) }])
    expect(JSON.stringify(await rows())).not.toContain(code)
    const both = await Promise.all([otp.verify('ann@example.com', code), otp.verify('ann@example.com', code)])
    expect(both.sort()).toEqual([false, true])
    expect(await rows()).toEqual([])
  })

  it('keeps a hash that needs the secret, and that is another one for every address', async () => {
    const { otp, issue } = setup()
    const code = await issue('ann@example.com')
    const [row] = await rows()
    expect(row!.codeHash).toMatch(/^hmac:[\w-]{43}$/)
    expect(row!.codeHash).not.toContain(await hashToken(code))

    const store = dbOtpStore(db, { secret: SECRET })
    expect(await store.hashOtp('ann@example.com', code)).toBe(row!.codeHash)
    expect(await store.hashOtp('bob@example.com', code)).not.toBe(row!.codeHash)
    const other = dbOtpStore(db, { secret: 'another fixture-only secret of 32 characters' })
    expect(await other.hashOtp('ann@example.com', code)).not.toBe(row!.codeHash)
    expect(await setup(other).otp.verify('ann@example.com', code)).toBe(false)
    expect(await otp.verify('ann@example.com', code)).toBe(true)
  })

  it('takes no code without the secret', async () => {
    for (const secret of ['', 'short', undefined as unknown as string]) expect(() => dbOtpStore(db, { secret })).toThrow(/32 characters/)
    const { hashOtp: _hashOtp, ...wrapped } = dbOtpStore(db, { secret: SECRET })
    await expect(setup(wrapped).issue('ann@example.com')).rejects.toThrow('hashOtp')
    expect(await rows()).toEqual([])
  })

  it('allows only so many guesses, and a new code comes with new ones', async () => {
    const { otp, issue } = setup()
    const code = await issue('ann@example.com')
    const guesses = await Promise.allSettled(Array.from({ length: 10 }, () => otp.verify('ann@example.com', another(code))))
    expect(guesses.filter(({ status }) => status === 'fulfilled')).toHaveLength(3)
    await expect(otp.verify('ann@example.com', code)).rejects.toBeInstanceOf(OtpAttemptsExceededError)
    const fresh = await issue('ann@example.com')
    expect(await otp.verify('ann@example.com', fresh)).toBe(true)
  })

  it('ends after its time, and unused codes go after a day', async () => {
    const now = Date.parse('2026-12-24T12:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'], now })
    const { otp, issue } = setup()
    const code = await issue('ann@example.com')
    await issue('bob@example.com')
    vi.setSystemTime(now + 10 * 60_000 + 1)
    await expect(otp.verify('ann@example.com', code)).rejects.toBeInstanceOf(OtpExpiredError)
    await issue('cat@example.com')
    expect((await rows()).map(({ key }) => key).sort()).toEqual(['bob@example.com', 'cat@example.com'])
    vi.setSystemTime(now + 24 * 60 * 60_000 + 10 * 60_000 + 1)
    await issue('dan@example.com')
    expect((await rows()).map(({ key }) => key).sort()).toEqual(['cat@example.com', 'dan@example.com'])
  })
})
