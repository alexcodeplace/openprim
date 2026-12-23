import { count, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startNativeProofDatabase } from '../../../../tools/native-financial-proof-db.mjs'
import { authorize, exchangeToken, registerClient } from './index.js'
import { deriveCodeChallengeS256 } from './pkce.js'
import { oauthClients, oauthCodes, oauthProviderCreationSql, oauthProviderSchema, oauthTokens } from './schema.js'

type Harness = Awaited<ReturnType<typeof startNativeProofDatabase<typeof oauthProviderSchema>>>
let pg: Harness
beforeAll(async () => {
  pg = await startNativeProofDatabase(oauthProviderSchema, async () => {})
  await pg.pool.query(oauthProviderCreationSql())
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)
beforeEach(async () => {
  for (const table of [oauthTokens, oauthCodes, oauthClients]) await pg.db.delete(table)
})

const redirectUri = 'https://plugin.example.com/oauth/callback'
const codeVerifier = 'a-verifier-that-only-the-client-knows'

async function code(confidential = false) {
  const { clientId, clientSecret } = await registerClient(pg.db, { name: 'Plugin', redirectUris: [redirectUri], scopes: ['plugin.read'], confidential })
  const { code } = await authorize(pg.db, {
    clientId, redirectUri, codeChallenge: await deriveCodeChallengeS256(codeVerifier), codeChallengeMethod: 'S256', scope: 'plugin.read',
  }, { subjectId: 'ann', tenantId: 'acme' })
  return { code, codeVerifier, clientId, clientSecret, redirectUri }
}
const tokens = async (clientId: string) =>
  (await pg.db.select({ n: count() }).from(oauthTokens).where(eq(oauthTokens.clientId, clientId)))[0]!.n
const used = { name: 'OAuthCodeAlreadyUsedError', code: 'OAUTH_CODE_ALREADY_USED' }

describe('a code that is redeemed again', () => {
  it('ends the token it gave, and no other', async () => {
    const other = await code()
    await exchangeToken(pg.db, other)
    const input = await code()
    await exchangeToken(pg.db, input)
    expect(await tokens(input.clientId)).toBe(1)
    await expect(exchangeToken(pg.db, input)).rejects.toMatchObject(used)
    expect(await tokens(input.clientId)).toBe(0)
    expect(await tokens(other.clientId)).toBe(1)
  })

  it('ends it after the code has expired, too', async () => {
    const input = await code()
    await exchangeToken(pg.db, input)
    await pg.db.update(oauthCodes).set({ expiresAt: new Date(0) }).where(eq(oauthCodes.clientId, input.clientId))
    await expect(exchangeToken(pg.db, input)).rejects.toMatchObject(used)
    expect(await tokens(input.clientId)).toBe(0)
  })

  it('leaves the token alone without the verifier, the address or the client secret', async () => {
    const input = await code(true)
    await exchangeToken(pg.db, input)
    for (const wrong of [{ codeVerifier: 'another' }, { clientSecret: 'another' }, { clientSecret: undefined }, { redirectUri: 'https://other.example/' }]) {
      await expect(exchangeToken(pg.db, { ...input, ...wrong })).rejects.toThrow()
    }
    expect(await tokens(input.clientId)).toBe(1)
  })

  it('leaves no token when both arrive at the same moment, on two connections', async () => {
    for (let round = 0; round < 10; round++) {
      const input = await code()
      const results = await Promise.allSettled([exchangeToken(pg.db, input), exchangeToken(pg.db, input)])
      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: used })
      expect(await tokens(input.clientId)).toBe(0)
    }
  })
})
