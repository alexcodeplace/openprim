import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { changedMeanwhile, mustHold } from '@openprim/db/one-write'
import type { D1Client, PortableQuerier } from '@openprim/db/sqlite/d1'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken, verifyToken } from '@openprim/util/tokens'
import {
  InvalidOAuthClientNameError,
  InvalidOAuthClientSecretError,
  InvalidOAuthCodeChallengeError,
  InvalidOAuthCodeVerifierError,
  InvalidOAuthRedirectUrisError,
  InvalidOAuthScopeError,
  InvalidOAuthScopesError,
  OAuthClientNotFoundError,
  OAuthCodeAlreadyUsedError,
  OAuthCodeClientMismatchError,
  OAuthCodeExpiredError,
  OAuthCodeNotFoundError,
  OAuthCodePrincipalMissingError,
  OAuthRedirectUriMismatchError,
  MissingOAuthClientSecretError,
  UnsupportedCodeChallengeMethodError,
} from './errors.js'
import { verifyCodeVerifierS256 } from './pkce.js'
import { oauthClients, oauthCodes, oauthProviderCreationSql, oauthProviderD1Sql, oauthProviderMigrationSql, oauthProviderSchema, oauthTokens } from './schema.js'
import type {
  AuthorizeInput,
  ExchangeTokenInput,
  OAuthClient,
  OAuthAuthorizationPrincipal,
  OAuthTokenExchangeResult,
  OAuthTokenResult,
  RegisterOAuthClientInput,
  RegisterOAuthClientResult,
} from './types.js'

const ACCESS_TOKEN_TTL_SECS = 3600
const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000
const ACCESS_TOKEN_PREFIX_BYTES = 9
const ACCESS_TOKEN_SECRET_BYTES = 32
const CLIENT_SECRET_BYTES = 32

function normalizeName(name: string): string {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new InvalidOAuthClientNameError()
  }

  return name.trim()
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** https anywhere, http on this machine, and an app's own scheme in reverse-domain form such as `com.example.app:/callback`. */
function isSafeRedirectUri(value: unknown): value is string {
  // new URL() drops tabs and line breaks, so they have to be refused in the text itself.
  if (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value) || value.includes('#') || !URL.canParse(value)) return false
  const url = new URL(value)
  if (url.username || url.password) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) || url.protocol.includes('.')
}

function normalizeRedirectUris(redirectUris: string[]): string[] {
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every(isSafeRedirectUri)
  ) {
    throw new InvalidOAuthRedirectUrisError()
  }

  return [...redirectUris]
}

function normalizeScopes(scopes: string[]): string[] {
  if (
    !Array.isArray(scopes) ||
    scopes.length === 0 ||
    scopes.some((scope) => typeof scope !== 'string' || scope.trim().length === 0)
  ) {
    throw new InvalidOAuthScopesError()
  }

  return [...scopes]
}

function normalizeRequestedScope(scope: string, allowedScopes: string[]): string {
  if (typeof scope !== 'string' || scope.trim().length === 0) {
    throw new InvalidOAuthScopeError(String(scope))
  }

  const requestedScopes = scope.trim().split(/\s+/)
  for (const requestedScope of requestedScopes) {
    if (!allowedScopes.includes(requestedScope)) {
      throw new InvalidOAuthScopeError(scope)
    }
  }

  return requestedScopes.join(' ')
}

function normalizeCodeChallenge(codeChallenge: string): string {
  if (typeof codeChallenge !== 'string' || codeChallenge.trim().length === 0) {
    throw new InvalidOAuthCodeChallengeError()
  }

  return codeChallenge.trim()
}

function parseStringArray(raw: string): string[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== 'string')) {
      return null
    }
    return [...parsed]
  } catch {
    return null
  }
}

function mapClientRow(
  row:
    | {
        id: string
        name: string
        redirectUris: string
        scopes: string
        confidential: boolean
        createdAt: Date
      }
    | undefined,
): OAuthClient | null {
  if (!row) return null

  const redirectUris = parseStringArray(row.redirectUris)
  const scopes = parseStringArray(row.scopes)
  if (!redirectUris || !scopes) {
    return null
  }

  return {
    id: row.id,
    name: row.name,
    redirectUris,
    scopes,
    // D1 has no booleans and gives 0 or 1.
    confidential: Boolean(row.confidential),
    createdAt: row.createdAt,
  }
}

/** A new token as it is saved and as the client gets it. */
async function newAccessToken(input: { clientId: string; codeId: string; scope: string; now: Date }): Promise<{
  row: typeof oauthTokens.$inferInsert
  token: OAuthTokenResult
}> {
  const prefix = generateOpaqueToken(ACCESS_TOKEN_PREFIX_BYTES)
  const secret = generateOpaqueToken(ACCESS_TOKEN_SECRET_BYTES)
  return {
    row: {
      id: crypto.randomUUID(),
      clientId: input.clientId,
      codeId: input.codeId,
      accessTokenPrefix: prefix,
      accessTokenHash: await sha256(secret),
      scope: input.scope,
      tokenType: 'Bearer',
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + ACCESS_TOKEN_TTL_SECS * 1000),
    },
    token: {
      accessToken: `${prefix}.${secret}`,
      tokenType: 'Bearer',
      expiresIn: ACCESS_TOKEN_TTL_SECS,
      scope: input.scope,
    },
  }
}

function hasAuthorizationPrincipal(value: unknown): value is OAuthAuthorizationPrincipal {
  if (typeof value !== 'object' || value === null) return false

  const principal = value as Partial<OAuthAuthorizationPrincipal>
  return (
    typeof principal.subjectId === 'string' &&
    principal.subjectId.trim().length > 0 &&
    typeof principal.tenantId === 'string' &&
    principal.tenantId.trim().length > 0
  )
}

// The queries mean the same on Postgres and on D1, so they are written once, with the types of Postgres.

export async function registerClient<S extends Record<string, unknown>>(
  client: PortableQuerier<S>,
  input: RegisterOAuthClientInput,
): Promise<RegisterOAuthClientResult> {
  const db = client as Querier<S>
  const id = typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : crypto.randomUUID()
  const name = normalizeName(input.name)
  const redirectUris = normalizeRedirectUris(input.redirectUris)
  const scopes = normalizeScopes(input.scopes)
  const now = new Date()
  const clientSecret = input.confidential ? generateOpaqueToken(CLIENT_SECRET_BYTES) : undefined
  const clientSecretHash = clientSecret ? await sha256(clientSecret) : null

  await db.insert(oauthClients).values({
    id,
    name,
    redirectUris: JSON.stringify(redirectUris),
    scopes: JSON.stringify(scopes),
    confidential: input.confidential,
    clientSecretHash,
    createdAt: now,
  })

  return {
    clientId: id,
    clientSecret,
  }
}

export async function getClient<S extends Record<string, unknown>>(
  client: PortableQuerier<S>,
  id: string,
): Promise<OAuthClient | null> {
  const [row] = await (client as Querier<S>)
    .select({
      id: oauthClients.id,
      name: oauthClients.name,
      redirectUris: oauthClients.redirectUris,
      scopes: oauthClients.scopes,
      confidential: oauthClients.confidential,
      createdAt: oauthClients.createdAt,
    })
    .from(oauthClients)
    .where(eq(oauthClients.id, id))
    .limit(1)

  return mapClientRow(row)
}

export async function authorize<S extends Record<string, unknown>>(
  db: PortableQuerier<S>,
  input: AuthorizeInput,
  authorizationPrincipal: OAuthAuthorizationPrincipal,
): Promise<{ code: string }> {
  const principalSnapshot = {
    subjectId: authorizationPrincipal?.subjectId,
    tenantId: authorizationPrincipal?.tenantId,
  }
  if (!hasAuthorizationPrincipal(principalSnapshot)) {
    throw new OAuthCodePrincipalMissingError()
  }
  if (input.codeChallengeMethod !== 'S256') {
    throw new UnsupportedCodeChallengeMethodError(String(input.codeChallengeMethod))
  }

  const client = await getClient(db, input.clientId)
  if (!client) {
    throw new OAuthClientNotFoundError(input.clientId)
  }
  // Clients registered before the check may still have an unsafe address.
  if (!client.redirectUris.includes(input.redirectUri) || !isSafeRedirectUri(input.redirectUri)) {
    throw new OAuthRedirectUriMismatchError(input.redirectUri)
  }

  const scope = normalizeRequestedScope(input.scope, client.scopes)
  const codeChallenge = normalizeCodeChallenge(input.codeChallenge)
  const code = generateOpaqueToken()
  const codeHash = await sha256(code)
  const now = new Date()

  await (db as Querier<S>).insert(oauthCodes).values({
    id: crypto.randomUUID(),
    clientId: client.id,
    redirectUri: input.redirectUri,
    scope,
    codeChallenge,
    codeChallengeMethod: 'S256',
    codeHash,
    subjectId: principalSnapshot.subjectId,
    tenantId: principalSnapshot.tenantId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + AUTHORIZATION_CODE_TTL_MS),
    usedAt: null,
  })

  return { code }
}

/**
 * Trades a code for an access token. A code works once: redeemed again, it throws `OAuthCodeAlreadyUsedError` and deletes
 * the token it gave from `oauthTokens`. Pass the database itself, because a transaction around this call would undo that.
 */
export async function exchangeToken<S extends Record<string, unknown>>(
  client: TransactionalDatabase<S> | D1Client<S>,
  input: ExchangeTokenInput,
): Promise<OAuthTokenExchangeResult> {
  const db = client as TransactionalDatabase<S>
  // A request can leave it out.
  if (typeof input.code !== 'string') throw new OAuthCodeNotFoundError()
  const codeHash = await sha256(input.code)
  const [row] = await db
    .select({
      id: oauthCodes.id,
      clientId: oauthCodes.clientId,
      scope: oauthCodes.scope,
      codeChallenge: oauthCodes.codeChallenge,
      codeChallengeMethod: oauthCodes.codeChallengeMethod,
      redirectUri: oauthCodes.redirectUri,
      subjectId: oauthCodes.subjectId,
      tenantId: oauthCodes.tenantId,
      expiresAt: oauthCodes.expiresAt,
      usedAt: oauthCodes.usedAt,
      confidential: oauthClients.confidential,
      clientSecretHash: oauthClients.clientSecretHash,
    })
    .from(oauthCodes)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthCodes.clientId))
    .where(eq(oauthCodes.codeHash, codeHash))
    .limit(1)

  if (!row) {
    throw new OAuthCodeNotFoundError()
  }
  if (row.clientId !== input.clientId) {
    throw new OAuthCodeClientMismatchError(input.clientId)
  }
  if (row.redirectUri !== input.redirectUri) {
    throw new OAuthRedirectUriMismatchError(input.redirectUri)
  }

  const now = new Date()
  // Asked this way round, a date that can't be read is over.
  if (!row.usedAt && !(row.expiresAt > now)) {
    throw new OAuthCodeExpiredError()
  }
  if (row.codeChallengeMethod !== 'S256') {
    throw new UnsupportedCodeChallengeMethodError(row.codeChallengeMethod)
  }
  const authorizationPrincipal = {
    subjectId: row.subjectId,
    tenantId: row.tenantId,
  }
  if (!hasAuthorizationPrincipal(authorizationPrincipal)) {
    throw new OAuthCodePrincipalMissingError()
  }
  if (!(await verifyCodeVerifierS256(input.codeVerifier, row.codeChallenge))) {
    throw new InvalidOAuthCodeVerifierError()
  }
  if (row.confidential) {
    if (!input.clientSecret) {
      throw new MissingOAuthClientSecretError(input.clientId)
    }
    if (!row.clientSecretHash || !(await verifyToken(input.clientSecret, row.clientSecretHash))) {
      throw new InvalidOAuthClientSecretError(input.clientId)
    }
  }

  // RFC 6749, section 4.1.2: a code that is redeemed again ends the tokens it gave. Only after the checks above, so that
  // the code alone is not enough for it.
  const refuseUsedCode = async (): Promise<never> => {
    await db.delete(oauthTokens).where(eq(oauthTokens.codeId, row.id))
    throw new OAuthCodeAlreadyUsedError()
  }
  if (row.usedAt) return refuseUsedCode()

  const { row: tokenRow, token } = await newAccessToken({ clientId: row.clientId, codeId: row.id, scope: row.scope, now })
  const isUnused = and(eq(oauthCodes.id, row.id), isNull(oauthCodes.usedAt))!
  const useCode = (on: Querier<S>) => on.update(oauthCodes).set({ usedAt: now }).where(isUnused).returning({ id: oauthCodes.id })
  const saveToken = (on: Querier<S>) => on.insert(oauthTokens).values(tokenRow)

  const saved = isD1Client(client)
    // One batch: when somebody else used the code in between, it stops at the first statement and saves nothing.
    ? await client.batch([
        client.prepare(mustHold(sql`exists (select 1 from ${oauthCodes} where ${isUnused})`)), client.prepare(useCode(db)), client.prepare(saveToken(db)),
      ]).then(() => true, (error: unknown) => {
        if (changedMeanwhile(error)) return false
        throw error
      })
    : await db.transaction(async (tx) => {
        if ((await useCode(tx)).length === 0) return false
        await saveToken(tx)
        return true
        // Whoever waited for another exchange has to see that the code is used, also in a database that is set to another level.
      }, { isolationLevel: 'read committed' })
  // Outside the transaction, because the error would undo the delete inside it.
  return saved ? { token, authorizationPrincipal } : refuseUsedCode()
}

/**
 * Ends every token of this subject, and every code that has not been redeemed yet. Returns the number of tokens. A transaction of yours
 * needs the isolation level read committed, which is the normal one of Postgres.
 */
export async function revokeTokensForSubject<S extends Record<string, unknown>>(
  client: TransactionalDatabase<S> | PostgresTransaction<S> | D1Client<S>,
  subjectId: string,
): Promise<number> {
  const db = client as TransactionalDatabase<S> | PostgresTransaction<S>
  const useCodes = (on: Querier<S>) => on.update(oauthCodes).set({ usedAt: new Date() }).where(and(eq(oauthCodes.subjectId, subjectId), isNull(oauthCodes.usedAt)))
  const deleteTokens = (on: Querier<S>) => on.delete(oauthTokens)
    .where(inArray(oauthTokens.codeId, on.select({ id: oauthCodes.id }).from(oauthCodes).where(eq(oauthCodes.subjectId, subjectId))))
    .returning({ id: oauthTokens.id })

  if (isD1Client(client)) {
    const [, deleted] = await client.batch([client.prepare(useCodes(db)), client.prepare(deleteTokens(db))])
    return deleted.length
  }
  return db.transaction(async (tx) => {
    // The codes first: it waits for one that is being redeemed, and the next statement then sees the token that this gave.
    await useCodes(tx)
    return (await deleteTokens(tx)).length
  }, { isolationLevel: 'read committed' })
}

export {
  oauthClients,
  oauthCodes,
  oauthProviderCreationSql,
  oauthProviderD1Sql,
  oauthProviderMigrationSql,
  oauthProviderSchema,
  oauthTokens,
}
export { pushSchema } from './migrate.js'
export type { OAuthProviderSchema } from './schema.js'
export type { OAuthProviderError } from './errors.js'
export {
  isInvalidOAuthClientNameError,
  isInvalidOAuthClientSecretError,
  isInvalidOAuthCodeChallengeError,
  isInvalidOAuthCodeVerifierError,
  isInvalidOAuthRedirectUrisError,
  isInvalidOAuthScopeError,
  isInvalidOAuthScopesError,
  isOAuthClientNotFoundError,
  isOAuthCodeAlreadyUsedError,
  isOAuthCodeClientMismatchError,
  isOAuthCodeExpiredError,
  isOAuthCodeNotFoundError,
  isOAuthCodePrincipalMissingError,
  isOAuthProviderError,
  isOAuthRedirectUriMismatchError,
  isMissingOAuthClientSecretError,
  isUnsupportedCodeChallengeMethodError,
  InvalidOAuthClientNameError,
  InvalidOAuthClientSecretError,
  InvalidOAuthCodeChallengeError,
  InvalidOAuthCodeVerifierError,
  InvalidOAuthRedirectUrisError,
  InvalidOAuthScopeError,
  InvalidOAuthScopesError,
  OAuthClientNotFoundError,
  OAuthCodeAlreadyUsedError,
  OAuthCodeClientMismatchError,
  OAuthCodeExpiredError,
  OAuthCodeNotFoundError,
  OAuthCodePrincipalMissingError,
  OAuthRedirectUriMismatchError,
  MissingOAuthClientSecretError,
  UnsupportedCodeChallengeMethodError,
} from './errors.js'
export { deriveCodeChallengeS256, verifyCodeVerifierS256 } from './pkce.js'
export type {
  AuthorizeInput,
  ExchangeTokenInput,
  OAuthAuthorizationPrincipal,
  OAuthClient,
  OAuthTokenExchangeResult,
  OAuthTokenResult,
  RegisterOAuthClientInput,
  RegisterOAuthClientResult,
} from './types.js'
