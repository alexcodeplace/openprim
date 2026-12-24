import { createD1Client } from '@openprim/db/sqlite/d1'
import { createPgliteClient } from '@openprim/db/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createCustomEngine } from './engine.js'
import { pushSchema } from './migrate.js'
import { GRACE_WINDOW_MS } from './refresh.js'
import { authUsers, customAuthSchema, userSessions } from './schema.js'

type Db = ReturnType<typeof createPgliteClient<typeof customAuthSchema>>
/** What a browser keeps in its two cookies. */
type Browser = { access: string; refresh: string }

async function postgres() {
  const db = createPgliteClient({ schema: customAuthSchema })
  return { db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: customAuthSchema }) as unknown as Db, stop }
}

describe.each([['Postgres', postgres], ['D1', d1]] as const)('a renewal on %s', (name, open) => {
  let db: Db
  let stop: (() => Promise<void>) | undefined
  let engine: ReturnType<typeof createCustomEngine>
  let userId: string
  let sessionId: string
  let owner: Browser
  /** Another device of the same person. It stays signed in, or its session ends with the others. */
  let other: string

  /** Asks for new tokens. When the answer arrives, the browser keeps what is in it. */
  async function renew(browser: Browser, answer: 'arrives' | 'gets lost' = 'arrives') {
    const tokens = await engine.refresh(browser.refresh)
    if (tokens && answer === 'arrives') {
      browser.access = tokens.accessToken
      browser.refresh = tokens.refreshToken ?? browser.refresh
    }
    return tokens
  }
  const visit = async (access: string) => (await engine.verifySession(access)) !== null
  const aMinutePasses = () => db.update(userSessions).set({ lastRefreshedAt: new Date(Date.now() - GRACE_WINDOW_MS - 1000) }).where(eq(userSessions.id, sessionId))
  const activeSessions = async () =>
    (await db.select({ status: userSessions.status }).from(userSessions).where(eq(userSessions.userId, userId))).filter(({ status }) => status === 'active').length

  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db)
    const passwordHasher = {
      hash: async (password: string) => `port$${password}`,
      verify: async (password: string, stored: string) => ({ ok: stored === `port$${password}`, rehashNeeded: false }),
    }
    engine = createCustomEngine({ db, jwtSecrets: ['fixture-only signing key'], passwordHasher })
  }, 60_000)
  beforeEach(async () => {
    await db.delete(userSessions)
    await db.delete(authUsers)
    ;({ userId } = await engine.createUser({ email: 'ann@example.com', password: 'fixture' }))
    const session = await engine.signIn({ email: 'ann@example.com', password: 'fixture' })
    sessionId = session.principal.sessionId
    owner = { access: session.accessToken, refresh: session.refreshToken }
    other = (await engine.signIn({ email: 'ann@example.com', password: 'fixture' })).accessToken
  })
  afterAll(async () => stop?.())

  async function nobodyIsSignedOut() {
    expect(await activeSessions()).toBe(2)
    expect(await visit(other)).toBe(true)
  }
  async function everybodyIsSignedOut(...browsers: Browser[]) {
    expect(await activeSessions()).toBe(0)
    expect(await visit(other)).toBe(false)
    for (const { access, refresh } of browsers) {
      expect(await visit(access)).toBe(false)
      expect(await engine.refresh(refresh)).toBeNull()
    }
  }

  it.each([1, 3])('works again after its answer got lost, %i time(s) in a row', async (times) => {
    const lost: string[] = []
    for (let time = 0; time < times; time++) {
      const tokens = await renew(owner, 'gets lost')
      expect(tokens?.refreshToken).toBeDefined()
      lost.push(tokens!.accessToken)
      await aMinutePasses()
    }
    expect((await renew(owner))?.refreshToken).toBeDefined()
    expect(await visit(owner.access)).toBe(true)
    for (const access of lost) expect(await visit(access)).toBe(false)
    await aMinutePasses()
    expect((await renew(owner))?.refreshToken).toBeDefined()
    await nobodyIsSignedOut()
  })

  it('works again when only a request beside the lost one was answered', async () => {
    await renew(owner, 'gets lost')
    const beside = await renew(owner)
    expect(beside).toMatchObject({ principal: { userId } })
    expect(beside?.refreshToken).toBeUndefined()
    // This access token says nothing about the answer that got lost.
    expect(await visit(owner.access)).toBe(true)
    await aMinutePasses()
    expect((await renew(owner))?.refreshToken).toBeDefined()
    await nobodyIsSignedOut()
  })

  it('gives one new token to two requests at once', async () => {
    await renew(owner, 'gets lost')
    await aMinutePasses()
    const both = await Promise.all([engine.refresh(owner.refresh), engine.refresh(owner.refresh)])
    expect(both.filter((tokens) => tokens?.refreshToken)).toHaveLength(1)
    for (const tokens of both) expect(await visit(tokens!.accessToken)).toBe(true)
    await nobodyIsSignedOut()
  })

  describe('with a stolen token', () => {
    it('ends all sessions when the thief comes after the owner', async () => {
      const thief = { ...owner }
      await renew(owner)
      expect(await visit(owner.access)).toBe(true)
      await aMinutePasses()
      expect(await renew(thief)).toBeNull()
      await everybodyIsSignedOut(owner, thief)
    })

    it('ends all sessions when the owner comes back, if the owner had looked at one page only before the thief came', async () => {
      const thief = { ...owner }
      // This answer arrived, and nobody can know that before the next request.
      await renew(owner)
      await aMinutePasses()
      expect((await renew(thief))?.refreshToken).toBeDefined()
      expect(await visit(owner.access)).toBe(false)
      expect(await renew(owner)).toBeNull()
      await everybodyIsSignedOut(owner, thief)
    })

    it('ends all sessions when the owner comes after the thief', async () => {
      const thief = { ...owner }
      await renew(thief)
      expect(await visit(thief.access)).toBe(true)
      await aMinutePasses()
      expect(await renew(owner)).toBeNull()
      await everybodyIsSignedOut(owner, thief)
    })

    it('ends all sessions when the thief waited until the owner was back', async () => {
      const thief = { ...owner }
      await renew(thief)
      await aMinutePasses()
      expect((await renew(owner))?.refreshToken).toBeDefined()
      expect(await visit(thief.access)).toBe(false)
      expect(await renew(thief)).toBeNull()
      await everybodyIsSignedOut(owner, thief)
    })

    it('ends all sessions when the new token was used for the next renewal only', async () => {
      const thief = { ...owner }
      await renew(owner)
      await renew(owner)
      expect(await renew(thief)).toBeNull()
      await everybodyIsSignedOut(owner, thief)
    })
  })

  it('lets the visitor in when it can not note that the answer arrived, and notices the thief after the next renewal', async () => {
    const thief = { ...owner }
    await renew(owner)
    const refusing = name === 'D1'
      ? ["CREATE TRIGGER refuse_note BEFORE UPDATE ON user_sessions WHEN new.unused_refresh_token_hash IS NULL BEGIN SELECT RAISE(ABORT, 'refused'); END"]
      : ["CREATE FUNCTION refuse_note() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$",
        'CREATE TRIGGER refuse_note BEFORE UPDATE ON user_sessions FOR EACH ROW WHEN (new.unused_refresh_token_hash IS NULL) EXECUTE FUNCTION refuse_note()']
    for (const statement of refusing) await db.execute(sql.raw(statement))
    try {
      expect(await visit(owner.access)).toBe(true)
      const [row] = await db.select({ unused: userSessions.unusedRefreshTokenHash }).from(userSessions).where(eq(userSessions.id, sessionId))
      expect(row?.unused).toEqual(expect.any(String))
    } finally {
      await db.execute(sql.raw(name === 'D1' ? 'DROP TRIGGER refuse_note' : 'DROP TRIGGER refuse_note ON user_sessions'))
    }
    await renew(owner)
    expect(await renew(thief)).toBeNull()
    await everybodyIsSignedOut(owner, thief)
  })

  it('takes the last renewal of a session from before this column for one that arrived', async () => {
    const earlier = { ...owner }
    await renew(owner)
    await db.update(userSessions).set({ unusedRefreshTokenHash: null }).where(eq(userSessions.id, sessionId))
    await aMinutePasses()
    expect(await renew(earlier)).toBeNull()
    await everybodyIsSignedOut(owner)
  })
})
