import type { Executes, TransactionalDatabase } from '@openprim/db'
import { d1 } from '@openprim/db/d1'
import type { MailMessage } from '@openprim/mail'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { createFirstAdmin, isFirstAdminError, pushSchema } from './first-admin.js'
import { createCustomEngine } from './engine-custom/engine.js'
import { authUsersCreationSql, customAuthSchema, userSessionsCreationSql } from './engine-custom/index.js'

const seedPassword = 'example owner password'
const pepper = { currentVersion: 'v1', secrets: { v1: 'test owner pepper' } }
const config = {
  scope: 'site-setup', roles: { viewer: ['content.read'], admin: ['users.manage'] }, role: 'admin' as const, page: 'https://example.test/install',
  from: 'setup@example.test', pepper,
}

type Schema = typeof customAuthSchema

function proofFrom(message: MailMessage): string {
  const href = message.text?.split('\n').at(-1)
  if (!href) throw new Error('Missing verification link')
  const link = new URL(href)
  expect(link.origin + link.pathname + link.search).toBe(config.page)
  const proof = new URLSearchParams(link.hash.slice(1)).get('proof')
  if (!proof) throw new Error('Missing delivered proof')
  return proof
}

describe.each(['sqlite', 'postgres'] as const)('the first admin on %s', dialect => {
  let db: Executes
  let postgres: Awaited<ReturnType<typeof startNativeProofDatabase<Schema>>> | undefined
  let sqlite: ReturnType<typeof d1<Schema>> | undefined
  let runtime: Miniflare | undefined
  const messages: MailMessage[] = []
  const mail = { async send(message: MailMessage) {
    messages.push(structuredClone(message))
    return { id: String(messages.length), provider: 'fixture' }
  } }
  const provider = (scope = config.scope) => createFirstAdmin({
    ...config, db, dialect, scope, mail, rateLimit: { limit: async ({ key }) => ({ success: !key.endsWith('too-often@example.test') }) },
  })

  const rows = (query: SQLWrapper) => db.execute(query)

  async function setup(target: Executes) {
    for (const ddl of [authUsersCreationSql(), userSessionsCreationSql()]) await target.execute(sql.raw(ddl))
    await pushSchema(target as ReturnType<typeof d1<Schema>>)
    await pushSchema(target as ReturnType<typeof d1<Schema>>) // can run again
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
      sqlite = d1(await runtime.getD1Database('DB'), customAuthSchema)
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
    await expect(authority.issue('Owner <owner@example.test>')).rejects.toSatisfy(isFirstAdminError)
    expect(messages).toHaveLength(0)
    const issued = await authority.issue('  Owner@example.test  ')
    expect(issued).toEqual({ validUntilMs: expect.any(Number) })
    expect(messages[0]?.to).toBe('owner@example.test')
    const proof = proofFrom(messages[0]!)
    expect(await rows(sql`SELECT digest FROM auth_email_owner_claims`)).toEqual([{ digest: await sha256(proof) }])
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
    expect((await authority.verify(replacement))?.userId).toBe(first?.userId)
    await db.execute(sql`UPDATE auth_email_owner_claims SET expires_at_ms = 0`)
    expect(await authority.verify(replacement)).toBeNull()
  })

  it('asks the limiter before it sends anything', async () => {
    await expect(provider().issue('Too-Often@example.test')).rejects.toMatchObject({ code: 'rate-limited', publicError: { code: 'FIRST_ADMIN_RATE_LIMITED', status: 429 } })
    expect(messages).toHaveLength(0)
  })

  it('refuses a sender with a line break before it sends anything', async () => {
    const authority = createFirstAdmin({
      ...config, db, dialect, mail, from: 'setup@example.test\r\nBcc: other@example.test', rateLimit: { limit: async () => ({ success: true }) },
    })
    await expect(authority.issue('owner@example.test')).rejects.toMatchObject({ code: 'unavailable' })
    expect(messages).toHaveLength(0)
  })

  it('tells a visitor about a wrong address, and nobody about a mistake in the settings', async () => {
    await expect(provider().issue('nobody')).rejects.toMatchObject({ code: 'invalid', publicError: { code: 'FIRST_ADMIN_INVALID', status: 400 } })
    let mistake: unknown
    try { provider('not a scope') } catch (error) { mistake = error }
    expect(isFirstAdminError(mistake)).toBe(true)
    expect(mistake).toMatchObject({ code: 'invalid', publicError: undefined })
  })

  it('refuses a role that is not on the list before it sends or writes anything', async () => {
    const wrong = { ...config, db, dialect, mail, rateLimit: { limit: async () => ({ success: true }) } }
    // @ts-expect-error TypeScript knows the names, too
    expect(() => createFirstAdmin({ ...wrong, role: 'amdin' })).toThrow('"amdin" is not one of your roles')
    expect(() => createFirstAdmin({ ...wrong, roles: {} as { admin: string[] } })).toThrow('roles needs at least one role')
    expect(messages).toHaveLength(0)
    expect(await rows(sql`SELECT scope FROM auth_email_owner_claims`)).toEqual([])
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
    expect(await rows(sql`SELECT id, roles FROM auth_users`)).toEqual([{ id: winner.userId, roles: '["admin"]' }])
    expect(await can('claim', winner)).toBe(false)
    expect(await can('replay', winner)).toBe(true)
    expect(await can('replay', firstWon ? other : owner)).toBe(false)
    expect(await authority.verify(firstWon ? proof : alternateProof)).toMatchObject({ userId: winner.userId })
    await expect(authority.issue('other@example.test')).rejects.toMatchObject({ code: 'rate-limited' })

    const engine = createCustomEngine({
      db: postgres?.db ?? sqlite as unknown as TransactionalDatabase<Schema>,
      jwtSecrets: ['session test key'], pepper,
    })
    expect((await engine.signIn({ email: firstWon ? email : 'other@example.test', password: seedPassword })).principal.userId)
      .toBe(winner.userId)
    await db.execute(sql`UPDATE auth_users SET roles = '["viewer"]'`)
    expect(await can('replay', winner)).toBe(false)
    await db.execute(sql`UPDATE auth_users SET roles = '["admin"]', session_version = 1`)
    expect(await can('replay', winner)).toBe(false)
  }, 30_000)

  it.runIf(dialect === 'postgres')('refuses a transaction that can not see another first admin', async () => {
    const authority = provider()
    await authority.issue('owner@example.test')
    const owner = (await authority.verify(proofFrom(messages[0]!)))!
    const provision = (isolationLevel: 'repeatable read' | 'serializable') =>
      postgres!.db.transaction((tx) => authority.provisionPostgres(tx, owner, seedPassword), { isolationLevel })
    await expect(provision('repeatable read')).rejects.toMatchObject({ code: 'invalid', publicError: undefined })
    expect(await rows(sql`SELECT id FROM auth_users`)).toEqual([])
    await provision('serializable')
    expect(await rows(sql`SELECT id FROM auth_users`)).toEqual([{ id: owner.userId }])
  })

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
