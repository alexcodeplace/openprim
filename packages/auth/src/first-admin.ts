import { getTransactionIdentity, type Dialect, type PostgresTransaction, type Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client, type PortableQuerier } from '@openprim/db/sqlite/d1'
import { createMail, type MailAdapter } from '@openprim/mail'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { hashPassword, pepperBinding, type PepperBinding } from './engine-custom/password.js'
import { authUsers } from './engine-custom/schema.js'
import { createRoles, type Roles } from './roles.js'
import type { RateLimit } from './types.js'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_FIRST_ADMIN: Partial<Record<string, { code: string; status: number }>> = {
  invalid: { code: 'FIRST_ADMIN_INVALID', status: 400 },
  'not-current': { code: 'FIRST_ADMIN_NOT_CURRENT', status: 409 },
  'rate-limited': { code: 'FIRST_ADMIN_RATE_LIMITED', status: 429 },
  unavailable: { code: 'FIRST_ADMIN_UNAVAILABLE', status: 503 },
}

const challengeLifetimeMs = 10 * 60_000
const resendIntervalMs = 60_000
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const scopePattern = /^[a-zA-Z0-9:_-]{1,96}$/
const proofPattern = /^[a-zA-Z0-9_-]{43}$/
const claims = sql.identifier('auth_email_owner_claims')
const ownerBrand = Symbol('first admin')

/** Somebody who opened the link that was sent to them. They become the first admin with `provisionPostgres` or `prepareD1`. */
export type FirstAdminClaim = Readonly<{
  [ownerBrand]: true
  userId: string
  validUntilMs: number
}>

export type FirstAdminErrorCode = 'invalid' | 'not-current' | 'rate-limited' | 'unavailable'

export class FirstAdminError extends Error {
  get publicError() { return PUBLIC_FIRST_ADMIN[this.code] }
  override readonly name = 'FirstAdminError'
  constructor(readonly code: FirstAdminErrorCode) {
    super('The first admin could not be created.')
  }
}

/** A mistake in the settings or the code of the app, so it stays inside. */
class FirstAdminConfigError extends FirstAdminError {
  override get publicError() { return undefined }
  constructor() { super('invalid') }
}

export function isFirstAdminError(value: unknown): value is FirstAdminError {
  return typeof value === 'object' && value !== null && 'name' in value && value.name === 'FirstAdminError' &&
    'code' in value && (value.code === 'invalid' || value.code === 'not-current' ||
      value.code === 'rate-limited' || value.code === 'unavailable')
}

export const firstAdminCreationSql = (): string =>
  `CREATE TABLE IF NOT EXISTS auth_email_owner_claims (
    scope text NOT NULL,
    email text NOT NULL,
    digest text NOT NULL UNIQUE CHECK (length(digest) = 64),
    owner_id text NOT NULL UNIQUE,
    issued_at_ms bigint NOT NULL,
    expires_at_ms bigint NOT NULL,
    consumed_at_ms bigint,
    PRIMARY KEY (scope, email)
  )`

/** Creates the table if it doesn't exist, on Postgres or D1. The tables of `/engine-custom` have to be there too. */
export async function pushSchema<S extends Record<string, unknown>>(db: PortableQuerier<S>): Promise<void> {
  await (db as Querier<S>).execute(isD1Client(db) ? sql.raw(firstAdminCreationSql()) : createInTurn(firstAdminCreationSql()))
}

export type FirstAdminMode = 'claim' | 'commit' | 'replay'

export interface FirstAdminConfig<R extends Roles = Roles> {
  db: { execute(query: SQLWrapper): PromiseLike<unknown> }
  dialect: Dialect
  /** A name for what is set up, such as `site-setup`. A link works only for the scope that it was made for. */
  scope: string
  /** The same list as in `createCustomAuth`. */
  roles: R
  /** The one that the first admin gets, such as `admin`. */
  role: keyof R & string
  /** The https address of your page with the form for the password. The link adds `#proof=…`, which stays in the browser. */
  page: string
  mail: MailAdapter
  from: string
  /** Asked before a link is sent. The rate limiter of Cloudflare fits as it is. */
  rateLimit: RateLimit
  /** The same as in `createCustomAuth`. */
  pepper: string | PepperBinding
}

export interface FirstAdmin {
  /** Sends the link to this address. Never put the proof into a response of yours. */
  issue(email: string): Promise<{ validUntilMs: number }>
  verify(proof: string): Promise<FirstAdminClaim | null>
  currentAuthority(owner: FirstAdminClaim, mode: FirstAdminMode): SQL
  provisionPostgres<S extends Record<string, unknown>>(
    tx: PostgresTransaction<S>, owner: FirstAdminClaim, password: string,
  ): Promise<void>
  prepareD1(db: Pick<D1Client, 'prepare'>, owner: FirstAdminClaim, password: string): Promise<readonly D1BatchItem[]>
}

function resultRows<Row>(result: unknown): readonly Row[] {
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) throw new FirstAdminError('unavailable')
  return rows as readonly Row[]
}

function pageOf(value: string): URL {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search) return url
  } catch {
    // Redact the configured URL from validation failures.
  }
  throw new FirstAdminConfigError()
}

function singleRow(result: readonly unknown[]): void {
  if (result.length !== 1) throw new FirstAdminError('not-current')
}

/**
 * Gives an empty site its first admin: whoever opens the link that was sent to them chooses a password and gets the account. It works
 * only as long as there is no user at all.
 */
export function createFirstAdmin<const R extends Roles>(config: FirstAdminConfig<R>): FirstAdmin {
  const { db, dialect, scope, role, from, rateLimit } = config
  const pepper = pepperBinding(config.pepper)
  if ((dialect !== 'postgres' && dialect !== 'sqlite') || !scopePattern.test(scope) || typeof rateLimit?.limit !== 'function') throw new FirstAdminConfigError()
  // Before a link goes out: once there is a user who can do nothing, there is no second try.
  if (!createRoles(config.roles).has(role)) throw new TypeError(`${JSON.stringify(role)} is not one of your roles`)
  const page = pageOf(config.page)
  const mail = createMail(config.mail)
  const capabilities = new WeakMap<FirstAdminClaim, string>()
  const roles = JSON.stringify([role])
  const postgres = dialect === 'postgres'
  const now = postgres ? sql`FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint`
    : sql`CAST(unixepoch('now', 'subsec') * 1000 AS INTEGER)`
  const stamp = postgres ? sql`clock_timestamp()` : sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  const noOwner = sql`NOT EXISTS (SELECT 1 FROM ${authUsers})`

  function matching(owner: FirstAdminClaim): SQL {
    const digest = capabilities.get(owner)
    if (!digest) throw new FirstAdminError('not-current')
    return sql`c.scope = ${scope} AND c.owner_id = ${owner.userId} AND c.digest = ${digest}
      AND c.expires_at_ms = ${owner.validUntilMs} AND c.expires_at_ms > ${now}`
  }

  function currentAuthority(owner: FirstAdminClaim, mode: FirstAdminMode): SQL {
    const current = matching(owner)
    if (mode === 'replay') {
      const lock = postgres ? sql`FOR SHARE OF c, u` : sql.empty()
      return sql`EXISTS (SELECT 1 FROM ${claims} c JOIN ${authUsers} u ON u.id = c.owner_id
        WHERE ${current} AND c.consumed_at_ms IS NOT NULL AND u.email = c.email
          AND u.status = 'active' AND u.roles = ${roles} AND u.session_version = 0 ${lock})`
    }
    if (mode !== 'claim' && mode !== 'commit') throw new FirstAdminConfigError()
    const lock = postgres && mode === 'commit' ? sql`FOR UPDATE OF c` : sql.empty()
    return sql`EXISTS (SELECT 1 FROM ${claims} c WHERE ${current}
      AND c.consumed_at_ms IS NULL AND ${noOwner} ${lock})`
  }

  async function ownerWrites(owner: FirstAdminClaim, password: string): Promise<readonly [SQL, SQL]> {
    const current = matching(owner)
    if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new FirstAdminError('invalid')
    const passwordHash = await hashPassword(password, pepper)
    return [
      sql`INSERT INTO ${authUsers} (id, email, password_hash, session_version, roles, status, created_at)
        SELECT c.owner_id, c.email, ${passwordHash}, 0, ${roles}, 'active', ${stamp}
        FROM ${claims} c WHERE ${current} AND c.consumed_at_ms IS NULL AND ${noOwner} RETURNING id`,
      sql`UPDATE ${claims} AS c SET consumed_at_ms = ${now}
        WHERE ${current} AND c.consumed_at_ms IS NULL RETURNING owner_id`,
    ]
  }

  return {
    async issue(rawEmail) {
      const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
      if (email.length > 254 || !emailPattern.test(email)) throw new FirstAdminError('invalid')
      try {
        if (!(await rateLimit.limit({ key: `auth:first-admin:${email}` })).success) throw new FirstAdminError('rate-limited')
        const proof = generateOpaqueToken()
        const digest = await sha256(proof)
        const [row] = resultRows<{ expires_at_ms: number | string }>(await db.execute(sql`
          INSERT INTO ${claims} (scope, email, digest, owner_id, issued_at_ms, expires_at_ms)
          SELECT ${scope}, ${email}, ${digest}, ${crypto.randomUUID()}, ${now}, ${now} + ${challengeLifetimeMs}
          WHERE ${noOwner}
          ON CONFLICT (scope, email) DO UPDATE SET digest = excluded.digest,
            issued_at_ms = excluded.issued_at_ms, expires_at_ms = excluded.expires_at_ms
          WHERE ${claims}.consumed_at_ms IS NULL
            AND ${claims}.issued_at_ms <= excluded.issued_at_ms - ${resendIntervalMs}
          RETURNING expires_at_ms`))
        if (!row) throw new FirstAdminError('rate-limited')
        const link = new URL(page)
        link.hash = new URLSearchParams({ proof }).toString()
        await mail.send({ from, to: email, subject: 'Verify ownership', text: `Verify your email to continue setup:\n\n${link.href}` })
        return { validUntilMs: Number(row.expires_at_ms) }
      } catch (error) {
        if (error instanceof FirstAdminError) throw error
        throw new FirstAdminError('unavailable')
      }
    },

    async verify(proof) {
      if (typeof proof !== 'string' || !proofPattern.test(proof)) return null
      const digest = await sha256(proof)
      const [row] = resultRows<{ owner_id: string; expires_at_ms: number | string }>(await db.execute(sql`
        SELECT owner_id, expires_at_ms FROM ${claims}
        WHERE scope = ${scope} AND digest = ${digest} AND expires_at_ms > ${now}`))
      if (!row) return null
      const owner = Object.freeze({ [ownerBrand]: true as const, userId: row.owner_id, validUntilMs: Number(row.expires_at_ms) })
      capabilities.set(owner, digest)
      return owner
    },

    currentAuthority,

    async provisionPostgres(tx, owner, password) {
      if (!postgres) throw new FirstAdminError('unavailable')
      getTransactionIdentity(tx)
      const [write, consume] = await ownerWrites(owner, password)
      await tx.execute(sql`LOCK TABLE ${authUsers} IN SHARE ROW EXCLUSIVE MODE`)
      // At this level the transaction can still see the empty table from before the lock, and there would be two first admins.
      const [settings] = await tx.execute<{ isolation: string }>(sql`SELECT current_setting('transaction_isolation') AS isolation`)
      if (settings?.isolation === 'repeatable read') throw new FirstAdminConfigError()
      singleRow(await tx.execute(write))
      singleRow(await tx.execute(consume))
    },

    async prepareD1(client, owner, password) {
      if (postgres) throw new FirstAdminError('unavailable')
      const [write, consume] = await ownerWrites(owner, password)
      return [client.prepare(write), client.prepare(d1AssertPreviousChanges()), client.prepare(consume),
        client.prepare(d1AssertPreviousChanges())]
    },
  }
}
