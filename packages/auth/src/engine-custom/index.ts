import { reactivateUser } from './reactivation.js'
import { and, count, eq, gt, isNotNull, like, ne, not, or, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { generateOpaqueToken, hashToken } from '@openprim/util/tokens'
import type {
  AuthEngine,
  Principal,
  RefreshResult,
  SignInCredentials,
  SignInResult,
  UserAdminEngine,
} from '../index.js'
import { AuthError, InvalidSessionError, RateLimitedError, UserNotFoundError } from '../index.js'
import { hasD1Storage } from './d1-session-storage.js'
import { buildVerificationSentinel, hashPassword, SCHEME, shouldUpgradeHash, verifyPassword, type PepperBinding } from './password.js'
import { rotateRefreshToken, SESSION_TTL_MS, bumpSessionVersion } from './refresh.js'
import { issueRefreshToken, refreshTokenSession } from './refresh-token.js'
import {
  issueServiceToken,
  listServiceTokensForUser,
  resolveServiceToken,
  revokeServiceToken,
  revokeServiceTokensForUser,
} from './service-token.js'
import { authUsers, customAuthSchema, serviceTokens, userSessions, authUsersCreationSql, userSessionsCreationSql, authUsersStatusMigrationSql, userSessionsIndexesSql, serviceTokensCreationSql } from './schema.js'
import {
  ACCESS_TOKEN_TTL_SECS,
  REFRESH_TOKEN_TTL_SECS,
  signSession,
  verifySession,
} from './session.js'

export type RateLimitScope = 'auth.login' | 'auth.refresh'

export type RateLimitHook = (
  scope: RateLimitScope,
  subjectKey: string,
) => Promise<{ allowed: boolean }>

/**
 * Host-supplied password hashing. `verify` performs a full check of the encoded hash and
 * reports whether a successful check should upgrade it through `hash`.
 */
export type PasswordHasher = {
  hash(password: string): Promise<string>
  verify(password: string, stored: string): Promise<{ ok: boolean; rehashNeeded: boolean }>
}

export type CustomEngineConfig<S extends Record<string, unknown> = typeof customAuthSchema> = {
  db: TransactionalDatabase<S> | PostgresTransaction<S>
  schema?: S
  jwtSecrets: string[]
  /** Supply all active built-in pepper secrets while migrating existing hashes through the port. */
  pepper?: PepperBinding
  /** Host-managed password hashing. */
  passwordHasher?: PasswordHasher
  /** The cookie in which your app keeps the access token. `getSession` reads it. Defaults to `access_token`. */
  accessCookieName?: string
  rateLimit?: RateLimitHook
} & ({ pepper: PepperBinding } | { passwordHasher: PasswordHasher })

export class InvalidEngineConfigError extends Error {
  override readonly name = 'InvalidEngineConfigError'

  constructor(message: string, readonly field: 'jwtSecrets' | 'pepper' | 'passwordHasher') {
    super(message)
  }
}

export class PasswordHasherError extends AuthError {
  override readonly name = 'PasswordHasherError'
  readonly code = 'AUTH_PASSWORD_HASH_FAILED'

  constructor() {
    super('password hashing failed')
  }
}

export function isPasswordHasherError(error: unknown): error is PasswordHasherError {
  return typeof error === 'object' && error !== null &&
    'code' in error && error.code === 'AUTH_PASSWORD_HASH_FAILED'
}

export type UserSessionState = {
  sessionVersion: number
  roles: string[]
  status: 'active' | 'disabled'
}

function parseRoles(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as string[]) : ['user']
  } catch {
    return ['user']
  }
}

function toPrincipal(userId: string, sessionId: string, roles: string[]): Principal {
  return { userId, sessionId, roles }
}

export async function lookupUserSessionState<S extends Record<string, unknown>>(
  db: Querier<S>,
  userId: string,
  usersTable: typeof authUsers = authUsers,
): Promise<UserSessionState | null> {
  const [row] = await db
    .select({
      sessionVersion: usersTable.sessionVersion,
      roles: usersTable.roles,
      status: usersTable.status,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1)
  if (!row) return null
  return {
    sessionVersion: row.sessionVersion,
    roles: parseRoles(row.roles),
    status: row.status === 'disabled' ? 'disabled' : 'active',
  }
}

async function assertUserExists<S extends Record<string, unknown>>(
  db: Querier<S>,
  usersTable: typeof authUsers,
  userId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1)
  if (!row) {
    throw new UserNotFoundError(`user not found: ${userId}`, userId)
  }
}

type PasswordVerification = { ok: boolean; rehashNeeded: boolean }

type Passwords = {
  hash(password: string): Promise<string>
  verify(password: string, stored: string): Promise<PasswordVerification>
  /** Runs the configured verifiers against sentinels for an unavailable account. */
  dummyVerify(password: string): Promise<void>
  prepareLogin?: () => Promise<string>
}

const REJECTED_PASSWORD: Readonly<PasswordVerification> = { ok: false, rehashNeeded: false }

function createPasswords(port: PasswordHasher | undefined, pepper: PepperBinding | undefined): Passwords {
  if (port) {
    const builtInPrefix = `${SCHEME}$`
    const hash = async (password: string): Promise<string> => {
      try {
        const stored = await port.hash(password)
        if (typeof stored === 'string' && stored.trim() && (!pepper || !stored.startsWith(builtInPrefix))) {
          return stored
        }
      } catch {
        // The adapter may put credentials in its diagnostics.
      }
      throw new PasswordHasherError()
    }
    let dummy: Promise<string> | undefined
    const getDummy = (): Promise<string> => {
      dummy ??= hash(generateOpaqueToken()).catch((error: unknown) => {
        dummy = undefined
        throw error
      })
      return dummy
    }

    const verifyPort = async (password: string, stored: string): Promise<PasswordVerification | undefined> => {
      try {
        const { ok, rehashNeeded } = await port.verify(password, stored)
        if (typeof ok === 'boolean' && typeof rehashNeeded === 'boolean') return { ok, rehashNeeded }
      } catch {
        // Infrastructure errors and unsupported encodings both fail the credential check.
      }
      return undefined
    }

    const verify = async (password: string, stored?: string): Promise<PasswordVerification> => {
      const sentinel = await getDummy()
      const legacyHash = pepper && stored?.startsWith(builtInPrefix) ? stored : undefined
      const portResult = await verifyPort(password, legacyHash === undefined && stored !== undefined ? stored : sentinel)
      const legacyOk = pepper
        ? await verifyPassword(password, legacyHash ?? buildVerificationSentinel(pepper.currentVersion), pepper)
          .catch(() => undefined)
        : false

      if (!portResult || legacyOk === undefined || stored === undefined) return REJECTED_PASSWORD
      if (legacyHash !== undefined) return { ok: legacyOk, rehashNeeded: legacyOk }
      return portResult
    }
    return {
      hash,
      verify,
      prepareLogin: getDummy,
      async dummyVerify(password) {
        await verify(password)
      },
    }
  }
  const binding = pepper!
  return {
    hash: (password) => hashPassword(password, binding),
    async verify(password, stored) {
      const ok = await verifyPassword(password, stored, binding)
      return { ok, rehashNeeded: false }
    },
    async dummyVerify(password) {
      await verifyPassword(password, buildVerificationSentinel(binding.currentVersion), binding)
    },
  }
}

export function createCustomEngine<S extends Record<string, unknown> = typeof customAuthSchema>(
  config: CustomEngineConfig<S>,
): AuthEngine & UserAdminEngine {
  const tables = {
    authUsers: (config.schema?.authUsers as typeof authUsers | undefined) ?? authUsers,
    userSessions: (config.schema?.userSessions as typeof userSessions | undefined) ?? userSessions,
    serviceTokens: (config.schema?.serviceTokens as typeof serviceTokens | undefined) ?? serviceTokens,
  }

  // Fail-closed construction: an empty HMAC key must never sign, and a missing current-pepper
  // secret would short-circuit the sentinel verify (re-opening the enumeration timing oracle).
  if (config.jwtSecrets.length === 0 || config.jwtSecrets.some((s) => s.length === 0)) {
    throw new InvalidEngineConfigError(
      'createCustomEngine: jwtSecrets must contain at least one non-empty secret',
      'jwtSecrets',
    )
  }
  const pepper = config.pepper
  const port = config.passwordHasher
  if (port !== undefined && (typeof port?.hash !== 'function' || typeof port?.verify !== 'function')) {
    throw new InvalidEngineConfigError('createCustomEngine: passwordHasher must provide hash and verify', 'passwordHasher')
  }
  if ((port === undefined || pepper !== undefined) && !pepper?.secrets?.[pepper.currentVersion]) {
    throw new InvalidEngineConfigError(
      `createCustomEngine: pepper secret missing for currentVersion "${config.pepper?.currentVersion}"`,
      'pepper',
    )
  }

  const jwtSecrets = config.jwtSecrets
  const passwords = createPasswords(port, pepper)

  return {
    ...(config.accessCookieName === undefined ? {} : { accessCookieName: config.accessCookieName }),

    async signIn(credentials: SignInCredentials): Promise<SignInResult> {
      if (config.rateLimit) {
        const rl = await config.rateLimit('auth.login', credentials.email.toLowerCase())
        if (!rl.allowed) {
          const err = new RateLimitedError('rate limited', 'auth.login') as RateLimitedError
          throw err
        }
      }

      // The first attempt initializes the port sentinel before checking whether the account exists.
      if (passwords.prepareLogin) await passwords.prepareLogin()

      const [user] = await config.db
        .select()
        .from(tables.authUsers)
        .where(eq(tables.authUsers.email, credentials.email.toLowerCase()))
        .limit(1)

      if (!user?.passwordHash || user.status === 'disabled') {
        // Constant-time guard: run the full KDF even for unknown/disabled email so response
        // latency is indistinguishable from a wrong-password attempt on a real account.
        // Without this, the fast no-KDF path leaks which emails are registered admins.
        // The sentinel is built from the canonical ITERATIONS, so its cost can never drift from
        // the real-account verify path (iteration-parity is the property that closes the oracle).
        // The port uses its own sentinel encoding. In migration mode both verifiers do work.
        await passwords.dummyVerify(credentials.password)
        throw new InvalidSessionError('invalid credentials', 'bad_credentials')
      }

      const { ok, rehashNeeded } = await passwords.verify(credentials.password, user.passwordHash)
      if (!ok) throw new InvalidSessionError('invalid credentials', 'bad_credentials')

      // Lazy pepper upgrade: re-hash under currentVersion so old versions can eventually be
      // removed from secrets. CAS on the WHERE clause prevents clobbering a concurrent
      // setPassword (if the hash changed between our read and this write, no-op is correct).
      // Must not deny an authenticated login — DB hiccup is best-effort.
      let checkedHash = user.passwordHash
      try {
        if (rehashNeeded || (!port && pepper && shouldUpgradeHash(user.passwordHash, pepper.currentVersion))) {
          const upgradedHash = await passwords.hash(credentials.password)
          const [upgraded] = await config.db
            .update(tables.authUsers)
            .set({ passwordHash: upgradedHash })
            .where(
              and(
                eq(tables.authUsers.id, user.id),
                eq(tables.authUsers.passwordHash, user.passwordHash),
              ),
            )
            .returning({ id: tables.authUsers.id })
          if (upgraded) checkedHash = upgradedHash
        }
      } catch {
        // transient failure benign — auth already succeeded; next login retries the upgrade
      }

      const sessionId = crypto.randomUUID()
      const refreshToken = await issueRefreshToken(sessionId, jwtSecrets[0]!)
      const refreshTokenHash = await hashToken(refreshToken)
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()
      const roles = parseRoles(user.roles)

      const users = tables.authUsers
      const sessions = tables.userSessions
      // Hold a shared lock through issuance so a concurrent account update is rechecked after it commits.
      const column = (field: { name: string }) => sql.identifier(field.name)
      const matches = and(
        eq(users.id, user.id),
        eq(users.sessionVersion, user.sessionVersion),
        eq(users.passwordHash, checkedHash),
        eq(users.roles, user.roles),
        ne(users.status, 'disabled'),
      )
      const result = hasD1Storage(config.db) ? await config.db.execute(sql`
        insert into ${sessions} (
          ${column(sessions.id)}, ${column(sessions.userId)}, ${column(sessions.refreshTokenHash)},
          ${column(sessions.expiresAt)}, ${column(sessions.status)}
        )
        select ${sessionId}, ${users.id}, ${refreshTokenHash}, ${expiresAt}, 'active'
        from ${users}
        where ${matches}
        returning ${column(sessions.id)}
      `) : await config.db.execute(sql`
        insert into ${sessions} (
          ${column(sessions.id)}, ${column(sessions.userId)}, ${column(sessions.refreshTokenHash)},
          ${column(sessions.expiresAt)}, ${column(sessions.status)}
        )
        select ${sessionId}, ${users.id}, ${refreshTokenHash}, ${expiresAt}::timestamptz, 'active'
        from ${users}
        where ${matches}
        for share
        returning ${column(sessions.id)}
      `)
      const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows
      if (!Array.isArray(rows) || rows.length === 0) {
        throw new InvalidSessionError('the session ended during sign-in', 'session_ended')
      }

      const accessToken = await signSession(
        {
          sub: user.id,
          sid: sessionId,
          sv: user.sessionVersion,
        },
        jwtSecrets[0]!,
        ACCESS_TOKEN_TTL_SECS,
      )

      return {
        principal: toPrincipal(user.id, sessionId, roles),
        accessToken,
        refreshToken,
      }
    },

    async signOut(sessionId: string, refreshToken?: string): Promise<void> {
      // Once the access token has expired, the refresh token is all that still names the session.
      const named = refreshToken ? await refreshTokenSession(refreshToken, jwtSecrets) : null
      const byToken = named
        ? eq(tables.userSessions.id, named)
        : refreshToken ? eq(tables.userSessions.refreshTokenHash, await hashToken(refreshToken)) : undefined
      await config.db
        .update(tables.userSessions)
        .set({ status: 'revoked' })
        .where(or(eq(tables.userSessions.id, sessionId), byToken))
    },

    async verifySession(token: string): Promise<Principal | null> {
      const claims = await verifySession(token, jwtSecrets)
      if (!claims) return null

      const [row] = await config.db
        .select({
          sessionVersion: tables.authUsers.sessionVersion,
          roles: tables.authUsers.roles,
          userStatus: tables.authUsers.status,
          sessionStatus: tables.userSessions.status,
        })
        .from(tables.userSessions)
        .innerJoin(tables.authUsers, eq(tables.userSessions.userId, tables.authUsers.id))
        .where(
          and(
            eq(tables.userSessions.id, claims.sid),
            eq(tables.authUsers.id, claims.sub),
            gt(tables.userSessions.expiresAt, new Date()),
          ),
        )
        .limit(1)

      if (!row) return null
      if (
        claims.sv < row.sessionVersion ||
        row.userStatus !== 'active' ||
        row.sessionStatus !== 'active'
      ) {
        return null
      }

      return toPrincipal(claims.sub, claims.sid, parseRoles(row.roles))
    },

    async refresh(refreshToken: string): Promise<RefreshResult | null> {
      if (config.rateLimit) {
        // subjectKey = hash prefix, never raw token bytes — the limiter store is not trusted
        // with a partial live credential.
        const rl = await config.rateLimit('auth.refresh', (await hashToken(refreshToken)).slice(0, 16))
        if (!rl.allowed) {
          const err = new RateLimitedError('rate limited', 'auth.refresh') as RateLimitedError
          throw err
        }
      }

      const result = await rotateRefreshToken(config.db, tables, refreshToken, jwtSecrets)

      if (result.kind === 'invalid') return null

      if (result.kind === 'reuse_detected') {
        return null
      }

      if (result.kind === 'grace' || result.kind === 'race_lost') {
        return {
          principal: toPrincipal(result.user.userId, result.user.sessionId, result.user.roles),
          accessToken: result.accessToken,
        }
      }

      return {
        principal: toPrincipal(result.user.userId, result.user.sessionId, result.user.roles),
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      }
    },

    async createUser(input) {
      const userId = crypto.randomUUID()
      const passwordHash = await passwords.hash(input.password)
      const roles = input.roles ?? ['user']
      await config.db.insert(tables.authUsers).values({
        id: userId,
        email: input.email.toLowerCase(),
        passwordHash,
        sessionVersion: 0,
        roles: JSON.stringify(roles),
        status: 'active',
        createdAt: new Date(),
      })
      return { userId }
    },

    async setPassword(userId: string, password: string): Promise<void> {
      const passwordHash = await passwords.hash(password)
      await config.db.transaction(async (tx) => {
        await tx
          .update(tables.authUsers)
          .set({ passwordHash })
          .where(eq(tables.authUsers.id, userId))
        await tx
          .update(tables.userSessions)
          .set({ status: 'revoked' })
          .where(eq(tables.userSessions.userId, userId))
        await bumpSessionVersion(tx, tables.authUsers, userId)
        // The session query has to see a sign-in that finished while the first update waited.
      }, { isolationLevel: 'read committed' })
    },

    async verifyPassword(password: string, storedHash: string): Promise<boolean> {
      return (await passwords.verify(password, storedHash)).ok
    },

    async listUsers(opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200)
      const offset = Math.max(opts?.offset ?? 0, 0)

      const [totalRow] = await config.db.select({ total: count() }).from(tables.authUsers)
      const rows = await config.db
        .select({
          id: tables.authUsers.id,
          email: tables.authUsers.email,
          roles: tables.authUsers.roles,
          status: tables.authUsers.status,
          createdAt: tables.authUsers.createdAt,
        })
        .from(tables.authUsers)
        .orderBy(tables.authUsers.createdAt, tables.authUsers.id)
        .limit(limit)
        .offset(offset)

      return {
        users: rows.map((row) => ({
          id: row.id,
          email: row.email,
          roles: parseRoles(row.roles),
          status: row.status === 'disabled' ? ('disabled' as const) : ('active' as const),
          createdAt: row.createdAt.toISOString(),
        })),
        total: Number(totalRow?.total ?? 0),
      }
    },

    async setUserRoles(userId: string, roles: string[]): Promise<void> {
      await assertUserExists(config.db, tables.authUsers, userId)
      await config.db
        .update(tables.authUsers)
        .set({ roles: JSON.stringify(roles) })
        .where(eq(tables.authUsers.id, userId))
      await bumpSessionVersion(config.db, tables.authUsers, userId)
    },

    enableUser: userId => reactivateUser(config.db, tables, userId),

    async disableUser(userId: string): Promise<void> {
      await assertUserExists(config.db, tables.authUsers, userId)
      await config.db
        .update(tables.authUsers)
        .set({ status: 'disabled' })
        .where(eq(tables.authUsers.id, userId))
      await config.db
        .update(tables.userSessions)
        .set({ status: 'revoked' })
        .where(eq(tables.userSessions.userId, userId))
      // A disabled user MUST lose EVERY credential class — PATs too, not just session cookies.
      await revokeServiceTokensForUser(config.db, tables.serviceTokens, userId)
      await bumpSessionVersion(config.db, tables.authUsers, userId)
    },
  }
}

/**
 * Returns the count of password hashes NOT on the current pepper version.
 * Zero means every active hash has been lazily upgraded — safe to drop the old version
 * from `PepperBinding.secrets` without opening a timing gap. See `shouldUpgradeHash` runbook.
 */
export async function countStalePasswordHashes<S extends Record<string, unknown>>(
  db: Querier<S>,
  currentPepperVersion: string,
  usersTable: typeof authUsers = authUsers,
): Promise<number> {
  // Pepper version must be a safe label (alphanumeric + hyphen/dot) — no LIKE metacharacters.
  // NB: `\w` would admit `_`, which is itself a SQL LIKE single-char wildcard — exclude it explicitly.
  if (!/^[a-zA-Z0-9.-]+$/.test(currentPepperVersion)) throw new Error(`invalid pepper version: ${currentPepperVersion}`)
  const prefix = `${SCHEME}$${currentPepperVersion}$`
  // Note: rows where storedIter > ITERATIONS (high-cost imports) will never be auto-upgraded by
  // signIn's lazy path (shouldUpgradeHash guards that). countStalePasswordHashes counts them as
  // stale — a deliberate conservative choice. Reach zero by manually re-hashing such rows.
  const [row] = await db
    .select({ n: count() })
    .from(usersTable)
    .where(and(isNotNull(usersTable.passwordHash), not(like(usersTable.passwordHash, `${prefix}%`))))
  return Number(row?.n ?? 0)
}

export {
  authUsers,
  userSessions,
  serviceTokens,
  customAuthSchema,
  authUsersCreationSql,
  userSessionsCreationSql,
  authUsersStatusMigrationSql,
  userSessionsIndexesSql,
  serviceTokensCreationSql,
  hashPassword,
  verifyPassword,
  signSession,
  verifySession as verifyAccessToken,
  rotateRefreshToken,
  bumpSessionVersion,
  issueServiceToken,
  listServiceTokensForUser,
  resolveServiceToken,
  revokeServiceToken,
  revokeServiceTokensForUser,
  ACCESS_TOKEN_TTL_SECS,
  REFRESH_TOKEN_TTL_SECS,
}
export type { PepperBinding } from './password.js'
export { shouldUpgradeHash } from './password.js'
export type { AccessClaims } from './session.js'
export { RefreshTransactionIsolationError } from './refresh.js'

export { UserActivationError, isUserActivationError } from '../user-activation.js'
export type { UserActivationErrorCode } from '../user-activation.js'
