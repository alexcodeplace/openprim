import { reactivateUser } from './reactivation.js'
import { and, count, eq, isNotNull, gt, like, ne, not, or, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import type { D1Client, PortableQuerier } from '@openprim/db/sqlite/d1'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { AuthError, EmailTakenError, InvalidSessionError, RateLimitedError, UserNotFoundError } from '../errors.js'
import type {
  AuthEngine,
  AuthUser,
  EndSessionsOptions,
  KeepOneOptions,
  AuthRequest,
  SessionTokens,
  SessionUser,
  SignInCredentials,
  SignInLimits,
} from '../types.js'
import { afterRow } from '../after-row.js'
import { parseRoles } from '../roles.js'
import { hasD1Storage } from './d1-session-storage.js'
import { changeUser, hasRole, type EndTokens } from './change-user.js'
import { buildVerificationSentinel, hashPassword, pepperBinding, SCHEME, shouldUpgradeHash, verifyPassword, type PepperBinding } from './password.js'
import { renewalOf, rotateRefreshToken, SESSION_TTL_MS } from './refresh.js'
import { issueRefreshToken, refreshTokenSession } from './refresh-token.js'
import { serviceKeys, type ServiceKeys } from './service-token.js'
import { authUsers, customAuthSchema, serviceTokens, userSessions } from './schema.js'
import { ACCESS_TOKEN_TTL_SECS, signSession, verifySession } from './session.js'

/**
 * Host-supplied password hashing. `verify` performs a full check of the encoded hash and
 * reports whether a successful check should upgrade it through `hash`. Make it once and not for each request: the engine
 * hashes a made-up password with it, for sign-ins with an unknown address, and keeps that hash for as long as this object lives.
 */
export type PasswordHasher = {
  hash(password: string): Promise<string>
  verify(password: string, stored: string): Promise<{ ok: boolean; rehashNeeded: boolean }>
}

export type CustomEngineConfig<S extends Record<string, unknown> = typeof customAuthSchema> = {
  /** A Postgres client with transactions, a transaction of one at read committed, or a D1 client. */
  db: TransactionalDatabase<S> | PostgresTransaction<S> | D1Client<S>
  schema?: S
  /** Sign the sessions. To change the secret, put the new one first and keep the old one until its sessions have ended. */
  jwtSecrets: string[]
  /**
   * A secret that is mixed into every stored password, so that the database alone is not enough to try passwords. Text counts as the version
   * `v1`. To change it: `{ currentVersion: 'v2', secrets: { v1: old, v2: next } }`.
   */
  pepper?: string | PepperBinding
  /** Your own password hashing. With `pepper` beside it, passwords that the engine hashed move over at the next sign-in. */
  passwordHasher?: PasswordHasher
  /**
   * Ends the keys that the engine does not know, whenever it ends the sessions of a user: a new password, `disableUser` and
   * `endSessions`. It gets the transaction in which this happens, and an error undoes all of it. On D1, which has no such
   * transactions, it gets your client after the sessions have ended.
   */
  endTokens?: EndTokens<S>
} & SignInLimits & ({ pepper: string | PepperBinding } | { passwordHasher: PasswordHasher })

/** The engine behind `createCustomAuth`: everything but cookies, and who may do what. */
export type CustomEngine = Omit<AuthEngine, 'signIn'> & {
  signIn(credentials: SignInCredentials, request?: AuthRequest): Promise<Required<SessionTokens>>
  startSession(userId: string): Promise<Required<SessionTokens>>
  endSessions(userId: string, options?: EndSessionsOptions): Promise<void>
  checkPassword(userId: string, password: string): Promise<boolean>
  setPassword(userId: string, password: string, options?: EndSessionsOptions): Promise<void>
  createUser(input: { email: string; password?: string; roles?: readonly string[] }): Promise<{ userId: string }>
  getUser(by: { userId: string } | { email: string }): Promise<AuthUser | null>
  listUsers(options?: ListUsersOptions): Promise<{ items: AuthUser[]; nextCursor: string | null; total?: number }>
  setUserRoles(userId: string, roles: readonly string[], options?: KeepOneOptions): Promise<void>
  disableUser(userId: string, options?: KeepOneOptions): Promise<void>
  enableUser(userId: string): Promise<void>
  keys: ServiceKeys
}

export type ListUsersOptions<Role extends string = string> = {
  role?: Role
  status?: AuthUser['status']
  /** At most 200, and 50 unless you say otherwise. */
  limit?: number
  /** `nextCursor` of the page before. */
  cursor?: string | null
  /** Counts all of them, too. */
  total?: boolean
}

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

type PasswordVerification = { ok: boolean; rehashNeeded: boolean }

type Passwords = {
  hash(password: string): Promise<string>
  verify(password: string, stored: string): Promise<PasswordVerification>
  /** Runs the configured verifiers against sentinels for an unavailable account. */
  dummyVerify(password: string): Promise<void>
  prepareLogin?: () => Promise<string>
}

const REJECTED_PASSWORD: Readonly<PasswordVerification> = { ok: false, rehashNeeded: false }

/** The made-up hash of each hasher, so that an engine for every request does not make one for every request. */
const sentinels = new WeakMap<PasswordHasher, string>()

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
    // Only the finished hash is shared. On Workers, a promise that another request started can not be awaited.
    let dummy: Promise<string> | undefined
    const getDummy = async (): Promise<string> => {
      const known = sentinels.get(port)
      if (known !== undefined) return known
      dummy ??= hash(generateOpaqueToken()).then((stored) => {
        sentinels.set(port, stored)
        return stored
      }).catch((error: unknown) => {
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
): CustomEngine {
  const tables = {
    authUsers: (config.schema?.authUsers as typeof authUsers | undefined) ?? authUsers,
    userSessions: (config.schema?.userSessions as typeof userSessions | undefined) ?? userSessions,
    serviceTokens: (config.schema?.serviceTokens as typeof serviceTokens | undefined) ?? serviceTokens,
  }

  // Fail-closed construction: an empty HMAC key must never sign, and a missing current-pepper
  // secret would short-circuit the sentinel verify (re-opening the enumeration timing oracle).
  if (config.jwtSecrets.length === 0 || config.jwtSecrets.some((s) => s.length === 0)) {
    throw new InvalidEngineConfigError(
      'createCustomAuth: jwtSecrets must contain at least one non-empty secret',
      'jwtSecrets',
    )
  }
  const pepper = config.pepper === undefined ? undefined : pepperBinding(config.pepper)
  const port = config.passwordHasher
  if (port !== undefined && (typeof port?.hash !== 'function' || typeof port?.verify !== 'function')) {
    throw new InvalidEngineConfigError('createCustomAuth: passwordHasher must provide hash and verify', 'passwordHasher')
  }
  if ((port === undefined || pepper !== undefined) && !pepper?.secrets?.[pepper.currentVersion]) {
    throw new InvalidEngineConfigError(
      `createCustomAuth: pepper secret missing for currentVersion "${pepper?.currentVersion}"`,
      'pepper',
    )
  }

  // The queries mean the same on both databases, so they are written once, with the types of PostgreSQL. What needs a transaction
  // asks which one it is.
  const db = config.db as TransactionalDatabase<S> | PostgresTransaction<S>
  const jwtSecrets = config.jwtSecrets
  const passwords = createPasswords(port, pepper)
  const change = (userId: string, what: Omit<Parameters<typeof changeUser<S>>[3], 'endTokens'>) =>
    changeUser(db, tables, userId, { ...what, endTokens: config.endTokens })

  const userColumns = {
    userId: tables.authUsers.id,
    email: tables.authUsers.email,
    roles: tables.authUsers.roles,
    status: tables.authUsers.status,
    createdAt: tables.authUsers.createdAt,
  }
  const toUser = (row: { userId: string; email: string; roles: string; status: string; createdAt: Date }): AuthUser => ({
    ...row,
    roles: parseRoles(row.roles),
    status: row.status === 'active' ? 'active' : 'disabled',
  })
  const keys = serviceKeys(db, tables)

  async function assertLimit(...parts: string[]): Promise<void> {
    if (config.rateLimit && !(await config.rateLimit.limit({ key: ['auth', ...parts].join(':') })).success) throw new RateLimitedError()
  }

  /** Starts a session for the user as it was read, unless the account has changed since. */
  async function issueSession(user: typeof authUsers.$inferSelect, checkedHash?: string): Promise<Required<SessionTokens>> {
    const sessionId = crypto.randomUUID()
    const refreshToken = await issueRefreshToken(sessionId, jwtSecrets[0]!)
    const refreshTokenHash = await sha256(refreshToken)
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()

    const users = tables.authUsers
    const sessions = tables.userSessions
    // Hold a shared lock through issuance so a concurrent account update is rechecked after it commits.
    const column = (field: { name: string }) => sql.identifier(field.name)
    const matches = and(
      eq(users.id, user.id),
      eq(users.sessionVersion, user.sessionVersion),
      checkedHash === undefined ? undefined : eq(users.passwordHash, checkedHash),
      eq(users.roles, user.roles),
      eq(users.status, 'active'),
    )
    const result = hasD1Storage(db) ? await db.execute(sql`
      insert into ${sessions} (
        ${column(sessions.id)}, ${column(sessions.userId)}, ${column(sessions.refreshTokenHash)},
        ${column(sessions.expiresAt)}, ${column(sessions.status)}
      )
      select ${sessionId}, ${users.id}, ${refreshTokenHash}, ${expiresAt}, 'active'
      from ${users}
      where ${matches}
      returning ${column(sessions.id)}
    `) : await db.execute(sql`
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

    return {
      principal: { userId: user.id, sessionId, roles: parseRoles(user.roles) },
      accessToken: await signSession({ sub: user.id, sid: sessionId, sv: user.sessionVersion }, jwtSecrets[0]!, ACCESS_TOKEN_TTL_SECS),
      refreshToken,
    }
  }

  /** Somebody has the answer of the last renewal, so the token before it is no longer one whose answer got lost. */
  async function markUsed(sessionId: string, refreshTokenHash: string): Promise<void> {
    const sessions = tables.userSessions
    try {
      await db.update(sessions).set({ unusedRefreshTokenHash: null })
        .where(and(eq(sessions.id, sessionId), eq(sessions.unusedRefreshTokenHash, refreshTokenHash)))
    } catch {
      // The next request tries again, and the next renewal says the same.
    }
  }

  return {
    keys,

    async signIn(credentials, request) {
      // By address first, so that one visitor who tries many accounts does not use up the attempts of their owners.
      const ip = request && config.getIp?.(request)
      if (ip) await assertLimit('login', 'ip', ip)
      await assertLimit('login', 'email', credentials.email.toLowerCase())

      // The first attempt initializes the port sentinel before checking whether the account exists.
      if (passwords.prepareLogin) await passwords.prepareLogin()

      const [user] = await db
        .select()
        .from(tables.authUsers)
        .where(eq(tables.authUsers.email, credentials.email.toLowerCase()))
        .limit(1)

      if (!user?.passwordHash || user.status !== 'active') {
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
          const [upgraded] = await db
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

      return issueSession(user, checkedHash)
    },

    async startSession(userId) {
      const [user] = await db.select().from(tables.authUsers).where(eq(tables.authUsers.id, userId)).limit(1)
      if (!user) throw new UserNotFoundError(userId)
      if (user.status !== 'active') throw new InvalidSessionError('the account is disabled', 'user_disabled')
      return issueSession(user)
    },

    async signOut({ accessToken, refreshToken }) {
      // Both tokens are signed and name their session, also when their time is over. An older refresh token is only known by its hash.
      const access = accessToken ? await verifySession(accessToken, jwtSecrets, { expired: true }) : null
      const named = refreshToken ? await refreshTokenSession(refreshToken, jwtSecrets) : null
      const session = or(
        access ? eq(tables.userSessions.id, access.sid) : undefined,
        named ? eq(tables.userSessions.id, named) : undefined,
        refreshToken && !named ? eq(tables.userSessions.refreshTokenHash, await sha256(refreshToken)) : undefined,
      )
      if (session) await db.update(tables.userSessions).set({ status: 'revoked' }).where(session)
    },

    async verifySession(token): Promise<SessionUser | null> {
      // Only a session token has dots. Without them it is a key for a script.
      if (!token.includes('.')) return keys.verify(token)
      const claims = await verifySession(token, jwtSecrets)
      if (!claims) return null

      const [row] = await db
        .select({
          sessionVersion: tables.authUsers.sessionVersion,
          roles: tables.authUsers.roles,
          userStatus: tables.authUsers.status,
          sessionStatus: tables.userSessions.status,
          currentHash: tables.userSessions.refreshTokenHash,
          previousHash: tables.userSessions.previousRefreshTokenHash,
          unusedHash: tables.userSessions.unusedRefreshTokenHash,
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

      if (claims.jti !== undefined) {
        // Neither the last renewal nor the one before: this answer counted as lost, and another one took its place.
        if (![row.currentHash, row.previousHash].some((hash) => hash && renewalOf(hash) === claims.jti)) return null
        if (row.unusedHash && renewalOf(row.unusedHash) === claims.jti) await markUsed(claims.sid, row.unusedHash)
      }
      return { userId: claims.sub, sessionId: claims.sid, roles: parseRoles(row.roles) }
    },

    async refresh(refreshToken) {
      const result = await rotateRefreshToken(db, tables, refreshToken, jwtSecrets)

      if (result.kind === 'invalid' || result.kind === 'reuse_detected') return null
      const { userId, sessionId, roles } = result.user
      return {
        principal: { userId, sessionId, roles },
        accessToken: result.accessToken,
        // Another request got the new one just now, and the browser keeps that.
        ...(result.kind === 'rotated' ? { refreshToken: result.refreshToken } : {}),
      }
    },

    async createUser(input) {
      const userId = crypto.randomUUID()
      const passwordHash = input.password === undefined ? null : await passwords.hash(input.password)
      const roles = input.roles ?? ['user']
      const [created] = await db.insert(tables.authUsers).values({
        id: userId,
        email: input.email.toLowerCase(),
        passwordHash,
        sessionVersion: 0,
        roles: JSON.stringify(roles),
        status: 'active',
        createdAt: new Date(),
        // Without a target, because an app may have its own unique index, such as one on lower(email). The ID is always new.
      }).onConflictDoNothing().returning({ id: tables.authUsers.id })
      if (!created) throw new EmailTakenError()
      return { userId }
    },

    async setPassword(userId: string, password: string, options?: EndSessionsOptions): Promise<void> {
      await change(userId, { set: { passwordHash: await passwords.hash(password) }, ends: options?.keepTokens ? 'sessions' : 'all' })
    },

    endSessions: (userId, options) => change(userId, { ends: options?.keepTokens ? 'sessions' : 'all' }),

    async checkPassword(userId, password) {
      await assertLimit('password', userId)
      const [user] = await db.select({ passwordHash: tables.authUsers.passwordHash }).from(tables.authUsers)
        .where(and(eq(tables.authUsers.id, userId), eq(tables.authUsers.status, 'active'))).limit(1)
      return user?.passwordHash ? (await passwords.verify(password, user.passwordHash)).ok : false
    },

    async getUser(by) {
      const [row] = await db
        .select(userColumns)
        .from(tables.authUsers)
        .where('userId' in by ? eq(tables.authUsers.id, by.userId) : eq(tables.authUsers.email, by.email.toLowerCase()))
        .limit(1)
      return row ? toUser(row) : null
    },

    async listUsers({ role, status, limit = 50, cursor, total } = {}) {
      const { authUsers: users } = tables
      const size = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200)
      const wanted = and(
        role === undefined ? undefined : hasRole(db, users, role),
        status === undefined ? undefined : status === 'active' ? eq(users.status, 'active') : ne(users.status, 'active'),
      )
      const rows = await db.select(userColumns).from(users).where(and(wanted, afterRow(users, cursor)))
        .orderBy(users.createdAt, users.id).limit(size + 1)
      const items = rows.slice(0, size).map(toUser)
      const [all] = total ? await db.select({ total: count() }).from(users).where(wanted) : []
      return { items, nextCursor: rows.length > size ? items.at(-1)!.userId : null, ...(all ? { total: Number(all.total) } : {}) }
    },

    setUserRoles: (userId, roles, options) => change(userId, {
      set: { roles: JSON.stringify(roles) },
      keepOne: options?.keepOne !== undefined && roles.includes(options.keepOne) ? undefined : options?.keepOne,
    }),

    enableUser: userId => reactivateUser(db, tables, userId),

    disableUser: (userId, options) => change(userId, { set: { status: 'disabled' }, ends: 'all', keepOne: options?.keepOne }),
  }
}

/**
 * Returns the count of password hashes NOT on the current pepper version.
 * Zero means every active hash has been lazily upgraded — safe to drop the old version
 * from `PepperBinding.secrets` without opening a timing gap. See `shouldUpgradeHash` runbook.
 */
export async function countStalePasswordHashes<S extends Record<string, unknown>>(
  db: PortableQuerier<S>,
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
  const [row] = await (db as Querier<S>)
    .select({ n: count() })
    .from(usersTable)
    .where(and(isNotNull(usersTable.passwordHash), not(like(usersTable.passwordHash, `${prefix}%`))))
  return Number(row?.n ?? 0)
}
