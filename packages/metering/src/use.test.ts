import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { createMetering, meteringSchema, pushSchema, type PolicyStore } from './index.js'

const db = createPgliteClient({ schema: meteringSchema })
beforeAll(async () => { await pushSchema(db) })
afterAll(async () => { await db.$client.close() })

let now: Date
beforeEach(async () => {
  now = new Date('2027-01-10T12:00:00Z')
  await db.execute(sql`DROP TABLE metering_reservation, metering_counter, metering_usage_event`) // the last one refuses to be emptied
  await pushSchema(db)
})

const period = { id: '2027-01', startsAt: new Date('2027-01-01T00:00:00Z'), endsAt: new Date('2027-02-01T00:00:00Z') }
const policies: PolicyStore = {
  resolve: async ({ account }, meter) => account === 'nobody' ? null : { meter, includedUnits: 100n, overage: 'deny', period, version: 'free' },
}
const metering = createMetering({ db, policies, clock: () => now })
const emails = { account: 'acme', meter: 'emails', units: 40n, idempotencyKey: 'campaign-1' }
const counted = async () => {
  const { committed, reserved } = await metering.usage({ subject: { tenantId: 'acme', account: 'acme' }, meter: 'emails', at: now })
  return { committed, reserved }
}

describe('use', () => {
  it('counts what the work says, or everything when it says nothing', async () => {
    expect(await metering.use(emails, async () => 25n)).toMatchObject({ committedUnits: 25n, releasedUnits: 15n })
    expect(await counted()).toEqual({ committed: 25n, reserved: 0n })
    expect(await metering.use({ ...emails, idempotencyKey: 'campaign-2' }, async () => {})).toMatchObject({ committedUnits: 40n, releasedUnits: 0n })
    expect(await counted()).toEqual({ committed: 65n, reserved: 0n })
  })

  it('holds the units while the work runs, and gives them back when it fails', async () => {
    const failed = metering.use(emails, async () => {
      expect(await counted()).toEqual({ committed: 0n, reserved: 40n })
      throw new Error('the mail server is down')
    })
    await expect(failed).rejects.toThrow('the mail server is down')
    expect(await counted()).toEqual({ committed: 0n, reserved: 0n })
  })

  it('tries again with the same key after a failure, as often as it takes', async () => {
    const work = vi.fn(async () => { if (work.mock.calls.length < 4) throw new Error('not yet') })
    for (let i = 0; i < 3; i++) await expect(metering.use(emails, work)).rejects.toThrow('not yet')
    expect(await metering.use(emails, work)).toMatchObject({ committedUnits: 40n })
    expect(await counted()).toEqual({ committed: 40n, reserved: 0n })
  })

  it('never does the work again once it has succeeded', async () => {
    const work = vi.fn(async () => 25n)
    const first = await metering.use(emails, work)
    now = new Date('2027-01-20T12:00:00Z')
    expect(await metering.use(emails, work)).toEqual(first)
    expect(work).toHaveBeenCalledOnce()
    expect(await counted()).toEqual({ committed: 25n, reserved: 0n })
  })

  it('does the work once when many calls come together', async () => {
    const work = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
    const calls = await Promise.allSettled(Array.from({ length: 8 }, () => metering.use(emails, work)))
    expect(work).toHaveBeenCalledOnce()
    expect(calls.filter(({ status }) => status === 'fulfilled').length).toBeGreaterThanOrEqual(1)
    for (const call of calls) if (call.status === 'rejected') expect(call.reason).toMatchObject({ code: 'RESERVATION_CONFLICT' })
    expect(await counted()).toEqual({ committed: 40n, reserved: 0n })
  })

  it('lets another try start when one never came to an end, and counts only that one', async () => {
    let finish = () => {}
    const lost = metering.use(emails, () => new Promise<void>((resolve) => { finish = resolve }))
    const lostEnd = expect(lost).rejects.toMatchObject({ code: 'RESERVATION_CONFLICT' })
    await vi.waitFor(async () => { expect((await counted()).reserved).toBe(40n) })
    now = new Date(now.getTime() + 4 * 60_000)
    await expect(metering.use(emails, async () => {})).rejects.toMatchObject({ code: 'RESERVATION_CONFLICT' })
    now = new Date(now.getTime() + 2 * 60_000)
    expect(await metering.use(emails, async () => {})).toMatchObject({ committedUnits: 40n })
    finish()
    await lostEnd
    expect(await counted()).toEqual({ committed: 40n, reserved: 0n })
  })

  it('counts work that outlived its hold', async () => {
    const work = vi.fn(async () => {
      now = new Date(now.getTime() + 6 * 60_000)
      expect(await metering.expireStale(now, 10)).toBe(1)
      return 25n
    })
    expect(await metering.use(emails, work)).toMatchObject({ committedUnits: 25n })
    expect(await metering.use(emails, work)).toMatchObject({ committedUnits: 25n })
    expect(work).toHaveBeenCalledOnce()
    expect(await counted()).toEqual({ committed: 25n, reserved: 0n })
  })

  it('counts work that outlived its hold when the try after it failed', async () => {
    expect(await metering.use(emails, async () => {
      now = new Date(now.getTime() + 6 * 60_000)
      await expect(metering.use(emails, async () => { throw new Error('not yet') })).rejects.toThrow('not yet')
    })).toMatchObject({ committedUnits: 40n })
    expect(await counted()).toEqual({ committed: 40n, reserved: 0n })
  })

  it('counts up to the limit when the work took more than the plan has left', async () => {
    await metering.use({ ...emails, idempotencyKey: 'campaign-0', units: 10n }, async () => {})
    await expect(metering.use(emails, async () => 101n)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    expect(await counted()).toEqual({ committed: 100n, reserved: 0n })
  })

  it('counts what was held when the work returns an invalid number', async () => {
    await expect(metering.use(emails, async () => -1n)).rejects.toMatchObject({ code: 'METERING_VALIDATION' })
    expect(await counted()).toEqual({ committed: 40n, reserved: 0n })
  })

  it('refuses before the work starts', async () => {
    const work = vi.fn(async () => {})
    await expect(metering.use({ ...emails, units: 101n }, work)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    await expect(metering.use({ ...emails, account: 'nobody' }, work)).rejects.toMatchObject({ code: 'ENTITLEMENT_DENIED' })
    for (const wrong of [{ units: 0n }, { account: '' }, { idempotencyKey: '' }, { maxMs: 0 }, { maxMs: Number.NaN }]) {
      await expect(metering.use({ ...emails, ...wrong }, work)).rejects.toMatchObject({ code: 'METERING_VALIDATION' })
    }
    expect(work).not.toHaveBeenCalled()
  })

  it('refuses a key that belongs to other work', async () => {
    await metering.use(emails, async () => {})
    const work = vi.fn(async () => {})
    for (const other of [{ units: 41n }, { meter: 'sms' }]) await expect(metering.use({ ...emails, ...other }, work)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    expect(work).not.toHaveBeenCalled()
  })

  it('keeps the tenant apart from the account when you name both', async () => {
    const { reservation } = await metering.use({ ...emails, tenantId: 'reseller' }, async () => {})
    expect(reservation.subject).toEqual({ tenantId: 'reseller', account: 'acme' })
  })
})
