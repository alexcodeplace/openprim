import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { authorize, exchangeToken, getClient, pushSchema, registerClient, revokeTokensForSubject } from './index.js'
import { deriveCodeChallengeS256 } from './pkce.js'
import { oauthProviderSchema } from './schema.js'

const open = async () => {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: oauthProviderSchema }), stop }
}
let db: Awaited<ReturnType<typeof open>>['db'], stop: () => Promise<void>
beforeAll(async () => {
  ({ db, stop } = await open())
  await pushSchema(db)
  await pushSchema(db) // can run again
}, 60_000)
beforeEach(async () => { for (const table of ['oauth_tokens', 'oauth_codes', 'oauth_clients']) await db.execute(sql.raw(`DELETE FROM ${table}`)) })
afterAll(async () => { await stop?.() })

const redirectUri = 'https://plugin.example.com/oauth/callback'
const codeVerifier = 'a-verifier-that-only-the-client-knows'

async function code(confidential = false, subjectId = 'ann') {
  const { clientId, clientSecret } = await registerClient(db, { name: 'Plugin', redirectUris: [redirectUri], scopes: ['plugin.read'], confidential })
  const { code } = await authorize(db, {
    clientId, redirectUri, codeChallenge: await deriveCodeChallengeS256(codeVerifier), codeChallengeMethod: 'S256', scope: 'plugin.read',
  }, { subjectId, tenantId: 'acme' })
  return { code, codeVerifier, clientId, clientSecret, redirectUri }
}
const count = async (query: SQL) => Number((await db.execute<{ n: number }>(query))[0]!.n)
const tokens = (clientId: string) => count(sql`SELECT count(*) AS n FROM oauth_tokens WHERE client_id = ${clientId}`)
const usedCodes = (clientId: string) => count(sql`SELECT count(*) AS n FROM oauth_codes WHERE client_id = ${clientId} AND used_at IS NOT NULL`)
const used = { name: 'OAuthCodeAlreadyUsedError', code: 'OAUTH_CODE_ALREADY_USED' }

describe('the OAuth provider on D1', () => {
  it('reads a client back as it was registered', async () => {
    for (const confidential of [true, false]) {
      const { clientId } = await registerClient(db, { name: 'Plugin', redirectUris: [redirectUri], scopes: ['plugin.read'], confidential })
      expect(await getClient(db, clientId)).toEqual({
        id: clientId, name: 'Plugin', redirectUris: [redirectUri], scopes: ['plugin.read'], confidential, createdAt: expect.any(Date),
      })
    }
    expect(await getClient(db, 'nobody')).toBeNull()
  })

  it('trades a code for a token once, and ends that token when the code comes again', async () => {
    const [other, input] = [await code(), await code(true)]
    await exchangeToken(db, other)
    expect(await exchangeToken(db, input)).toEqual({
      token: { accessToken: expect.stringMatching(/^[^.]+\.[^.]+$/), tokenType: 'Bearer', expiresIn: 3600, scope: 'plugin.read' },
      authorizationPrincipal: { subjectId: 'ann', tenantId: 'acme' },
    })
    expect(await tokens(input.clientId)).toBe(1)
    for (const missing of [undefined, null]) await expect(exchangeToken(db, { ...input, code: missing as never })).rejects.toMatchObject({ name: 'OAuthCodeNotFoundError' })
    await expect(exchangeToken(db, { ...input, clientSecret: 'another' })).rejects.toMatchObject({ name: 'InvalidOAuthClientSecretError' })
    expect(await tokens(input.clientId)).toBe(1)
    await expect(exchangeToken(db, input)).rejects.toMatchObject(used)
    expect(await tokens(input.clientId)).toBe(0)
    expect(await tokens(other.clientId)).toBe(1)
  })

  it('leaves no token when both arrive at the same moment', async () => {
    for (let round = 0; round < 5; round++) {
      const input = await code()
      const results = await Promise.allSettled([exchangeToken(db, input), exchangeToken(db, input)])
      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(results.find(({ status }) => status === 'rejected')).toMatchObject({ reason: used })
      expect(await tokens(input.clientId)).toBe(0)
    }
  })

  it('does not use the code up when the token can not be saved', async () => {
    const input = await code()
    await db.execute(sql.raw("CREATE TRIGGER no_tokens BEFORE INSERT ON oauth_tokens BEGIN SELECT RAISE(ABORT, 'no room'); END"))
    try {
      await expect(exchangeToken(db, input)).rejects.toThrow('no room')
    } finally {
      await db.execute(sql.raw('DROP TRIGGER no_tokens'))
    }
    expect(await usedCodes(input.clientId)).toBe(0)
    await expect(exchangeToken(db, input)).resolves.toMatchObject({ token: { tokenType: 'Bearer' } })
  })

  it.each(['1970-01-01T00:00:00.000Z', 'not a date'])('takes no code that ended at %j', async (expiresAt) => {
    const input = await code()
    await db.execute(sql`UPDATE oauth_codes SET expires_at = ${expiresAt} WHERE client_id = ${input.clientId}`)
    await expect(exchangeToken(db, input)).rejects.toMatchObject({ name: 'OAuthCodeExpiredError' })
    expect(await tokens(input.clientId)).toBe(0)
  })

  it('ends every token and every open code of one subject, and nothing of anybody else', async () => {
    const [first, second, unused, other] = [await code(), await code(true), await code(), await code(false, 'bob')]
    for (const input of [first, second, other]) await exchangeToken(db, input)
    expect(await revokeTokensForSubject(db, 'ann')).toBe(2)
    await expect(exchangeToken(db, unused)).rejects.toMatchObject(used)
    for (const { clientId } of [first, second, unused]) expect(await tokens(clientId)).toBe(0)
    expect(await tokens(other.clientId)).toBe(1)
    expect(await revokeTokensForSubject(db, 'ann')).toBe(0)
  })

  it('leaves no token of a code that is redeemed while the tokens end', async () => {
    for (let round = 0; round < 5; round++) {
      const input = await code()
      await Promise.allSettled([exchangeToken(db, input), revokeTokensForSubject(db, 'ann')])
      expect(await tokens(input.clientId)).toBe(0)
    }
  })

  it('leaves a table alone that has the same name and is not ours', async () => {
    const other = await open()
    try {
      await other.db.execute(sql.raw('CREATE TABLE oauth_codes (id text PRIMARY KEY, code text)'))
      await expect(pushSchema(other.db)).rejects.toThrow()
      expect(await other.db.execute(sql.raw("SELECT name FROM sqlite_master WHERE name = 'oauth_tokens'"))).toEqual([])
    } finally {
      await other.stop()
    }
  })
})
