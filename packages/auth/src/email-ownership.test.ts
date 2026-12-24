import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import type { MailMessage } from '@openprim/mail'
import { generateOpaqueToken, hashToken } from '@openprim/util/tokens'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { createEmailOwnership, emailOwnershipCreationSql, isEmailOwnershipError } from './email-ownership.js'
import { createCustomEngine } from './engine-custom/engine.js'
import { authUsersCreationSql, customAuthSchema, userSessionsCreationSql } from './engine-custom/index.js'

const seedPassword = 'example owner password'
const pepper = { currentVersion: 'v1', secrets: { v1: 'test owner pepper' } }
const config = {
  scope: 'site-setup', ownerRole: 'admin', verificationPage: 'https://example.test/install',
  from: 'setup@example.test', pepper,
}

type Schema = typeof customAuthSchema
type QueryDb = { execute(query: SQLWrapper): PromiseLike<unknown> }

function proofFrom(message: MailMessage): string {
  const href = message.text?.split('\n').at(-1)
  if (!href) throw new Error('Missing verification link')
  const link = new URL(href)
  expect(link.origin + link.pathname + link.search).toBe(config.verificationPage)
  const proof = new URLSearchParams(link.hash.slice(1)).get('proof')
  if (!proof) throw new Error('Missing delivered proof')
  return proof
}

describe.each(['sqlite', 'postgres'] as const)('verified email ownership on %s', dialect => {
  let db: QueryDb
  let postgres: Awaited<ReturnType<typeof startNativeProofDatabase<Schema>>> | undefined
  let sqlite: ReturnType<typeof createD1Client<Schema>> | undefined
  let runtime: Miniflare | undefined
  const messages: MailMessage[] = []
  const mail = { async send(message: MailMessage) {
    messages.push(structuredClone(message))
    return { id: String(messages.length), provider: 'fixture' }
  } }
  const provider = (scope = config.scope) => createEmailOwnership({
    ...config, db, dialect, scope, mail, async rateLimit() { return true },
  })

  async function rows(query: SQLWrapper) {
    const result = await db.execute(query)
    return Array.isArray(result) ? result : (result as { rows: readonly Record<string, unknown>[] }).rows
  }

  async function setup(target: QueryDb) {
    for (const ddl of [authUsersCreationSql(), userSessionsCreationSql(), emailOwnershipCreationSql()]) {
      await target.execute(sql.raw(ddl))
    }
  }

  beforeAll(async () => {
    if (dialect === 'postgres') {
      postgres = await startNativeProofDatabase(customAuthSchema, setup)
      db = postgres.db
    } else {
      runtime = new Miniflare({
        modules: true,
        script: 'export default { fetch: () => new Response(null) }',
        d1Databases: ['DB'],
      })
      sqlite = createD1Client(await runtime.getD1Database('DB'), { schema: customAuthSchema })
      db = sqlite
      await setup(db)
    }
  }, 120_000)
  beforeEach(async () => {
    messages.length = 0
    await db.execute(sql`DELETE FROM user_sessions`)
    await db.execute(sql`DELETE FROM auth_users`)
    await db.execute(sql`DELETE FROM auth_email_owner_claims`)
  })
  afterAll(async () => { await Promise.all([runtime?.dispose(), postgres?.stop()]) })

  it('mints a scoped, bounded proof from the delivered message and rotates it after the resend interval', async () => {
    const authority = provider()
    await expect(authority.issue('Owner <owner@example.test>')).rejects.toSatisfy(isEmailOwnershipError)
    expect(messages).toHaveLength(0)
    const issued = await authority.issue('  Owner@example.test  ')
    expect(issued).toEqual({ validUntilMs: expect.any(Number) })
    expect(messages[0]?.to).toBe('owner@example.test')
    const proof = proofFrom(messages[0]!)
    expect(await rows(sql`SELECT digest FROM auth_email_owner_claims`)).toEqual([{ digest: await hashToken(proof) }])
    const first = await authority.verify(proof)
    expect(JSON.stringify(first)).not.toContain(proof)
    expect(await provider('another-site').verify(proof)).toBeNull()
    expect(await authority.verify(generateOpaqueToken())).toBeNull()
    await expect(authority.issue('owner@example.test')).rejects.toMatchObject({ code: 'rate-limited' })
    expect(messages).toHaveLength(1)
    const foreign = await provider().verify(proof)
    expect(() => authority.currentAuthority(foreign!, 'claim')).toThrow(expect.objectContaining({ code: 'not-current' }))

    await db.execute(sql`UPDATE auth_email_owner_claims SET issued_at_ms = issued_at_ms - 60001`)
    await authority.issue('owner@example.test')
    expect(await authority.verify(proof)).toBeNull()
    const replacement = proofFrom(messages[1]!)
    expect((await authority.verify(replacement))?.subjectId).toBe(first?.subjectId)
    await db.execute(sql`UPDATE auth_email_owner_claims SET expires_at_ms = 0`)
    expect(await authority.verify(replacement)).toBeNull()
  })

  it('tells a visitor about a wrong address, and nobody about a mistake in the settings', async () => {
    await expect(provider().issue('nobody')).rejects.toMatchObject({ code: 'invalid', publicError: { code: 'EMAIL_OWNERSHIP_INVALID', status: 400 } })
    let mistake: unknown
    try { provider('not a scope') } catch (error) { mistake = error }
    expect(isEmailOwnershipError(mistake)).toBe(true)
    expect(mistake).toMatchObject({ code: 'invalid', publicError: undefined })
  })

  it('keeps proof consumption atomic with the first account and reauthorizes only the unchanged owner', async () => {
    const authority = provider()
    const email = 'owner@example.test'
    await authority.issue(email)
    const proof = proofFrom(messages[0]!)
    const owner = (await authority.verify(proof))!
    await authority.issue('other@example.test')
    const alternateProof = proofFrom(messages[1]!)
    const other = (await authority.verify(alternateProof))!
    const can = async (mode: 'claim' | 'commit' | 'replay', candidate = owner) => (await rows(sql`
      SELECT 1 AS allowed WHERE ${authority.currentAuthority(candidate, mode)}`)).length === 1
    expect(await can('claim')).toBe(true)
    expect(await can('replay')).toBe(false)
    const provision = async (candidate = owner, fail = false) => {
      if (postgres) {
        return postgres.db.transaction(async tx => {
          await authority.provisionPostgres(tx, candidate, seedPassword)
          if (fail) await tx.execute(sql`SELECT CAST('failed setup' AS bigint)`)
        })
      }
      const items = await authority.prepareD1(sqlite!, candidate, seedPassword)
      if (fail) await sqlite!.batch([items[0]!, ...items.slice(1), sqlite!.prepare(sql`SELECT json_extract('failed setup', '$')`)])
      else await sqlite!.batch([items[0]!, ...items.slice(1)])
    }
    await expect(provision(owner, true)).rejects.toThrow()
    expect(await rows(sql`SELECT id FROM auth_users`)).toEqual([])
    expect(await can('claim')).toBe(true)

    const settled = await Promise.allSettled([provision(), provision(other)])
    expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const firstWon = settled[0].status === 'fulfilled'
    const winner = firstWon ? owner : other
    expect(await rows(sql`SELECT id, roles FROM auth_users`)).toEqual([{ id: winner.subjectId, roles: '["admin"]' }])
    expect(await can('claim', winner)).toBe(false)
    expect(await can('replay', winner)).toBe(true)
    expect(await can('replay', firstWon ? other : owner)).toBe(false)
    expect(await authority.verify(firstWon ? proof : alternateProof)).toMatchObject({ subjectId: winner.subjectId })
    await expect(authority.issue('other@example.test')).rejects.toMatchObject({ code: 'rate-limited' })

    const engine = createCustomEngine({
      db: postgres?.db ?? sqlite as unknown as TransactionalDatabase<Schema>,
      jwtSecrets: ['session test key'], pepper,
    })
    expect((await engine.signIn({ email: firstWon ? email : 'other@example.test', password: seedPassword })).principal.userId)
      .toBe(winner.subjectId)
    await db.execute(sql`UPDATE auth_users SET roles = '["viewer"]'`)
    expect(await can('replay', winner)).toBe(false)
    await db.execute(sql`UPDATE auth_users SET roles = '["admin"]', session_version = 1`)
    expect(await can('replay', winner)).toBe(false)
  }, 30_000)

  it.runIf(dialect === 'sqlite')('guards proof replacement inside the native D1 batch', async () => {
    const authority = provider()
    const email = 'owner@example.test'
    await authority.issue(email)
    const owner = (await authority.verify(proofFrom(messages[0]!)))!
    const items = await authority.prepareD1(sqlite!, owner, seedPassword)
    await db.execute(sql`UPDATE auth_email_owner_claims SET issued_at_ms = issued_at_ms - 60001`)
    await authority.issue(email)
    await expect(sqlite!.batch([items[0]!, ...items.slice(1)])).rejects.toThrow()
    expect(await rows(sql`SELECT id FROM auth_users`)).toEqual([])
  })
})
