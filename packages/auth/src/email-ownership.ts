import { getTransactionIdentity, type Dialect, type PostgresTransaction } from '@openprim/db'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client } from '@openprim/db/sqlite/d1'
import { createMail, type MailAdapter } from '@openprim/mail'
import { generateOpaqueToken, hashToken } from '@openprim/util/tokens'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { hashPassword, type PepperBinding } from './engine-custom/password.js'
import { authUsers } from './engine-custom/schema.js'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_EMAIL_OWNERSHIP: Partial<Record<string, { code: string; status: number }>> = {
  invalid: { code: 'EMAIL_OWNERSHIP_INVALID', status: 400 },
  'not-current': { code: 'EMAIL_OWNERSHIP_NOT_CURRENT', status: 409 },
  'rate-limited': { code: 'EMAIL_OWNERSHIP_RATE_LIMITED', status: 429 },
  unavailable: { code: 'EMAIL_OWNERSHIP_UNAVAILABLE', status: 503 },
}

const challengeLifetimeMs = 10 * 60_000
const resendIntervalMs = 60_000
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const scopePattern = /^[a-zA-Z0-9:_-]{1,96}$/
const proofPattern = /^[a-zA-Z0-9_-]{43}$/
const claims = sql.identifier('auth_email_owner_claims')
const ownerBrand = Symbol('verified email owner')

export type VerifiedEmailOwner = Readonly<{
  [ownerBrand]: true
  subjectId: string
  validUntilMs: number
}>

export type EmailOwnershipErrorCode = 'invalid' | 'not-current' | 'rate-limited' | 'unavailable'

export class EmailOwnershipError extends Error {
  get publicError() { return PUBLIC_EMAIL_OWNERSHIP[this.code] }
  override readonly name = 'EmailOwnershipError'
  constructor(readonly code: EmailOwnershipErrorCode) {
    super('The email ownership claim could not be completed.')
  }
}

/** A mistake in the settings or the code of the app, so it stays inside. */
class EmailOwnershipConfigError extends EmailOwnershipError {
  override get publicError() { return undefined }
  constructor() { super('invalid') }
}

export function isEmailOwnershipError(value: unknown): value is EmailOwnershipError {
  return typeof value === 'object' && value !== null && 'name' in value && value.name === 'EmailOwnershipError' &&
    'code' in value && (value.code === 'invalid' || value.code === 'not-current' ||
      value.code === 'rate-limited' || value.code === 'unavailable')
}

export const emailOwnershipCreationSql = (): string =>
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

export type EmailOwnershipMode = 'claim' | 'commit' | 'replay'

export interface EmailOwnershipConfig {
  db: { execute(query: SQLWrapper): PromiseLike<unknown> }
  dialect: Dialect
  scope: string
  ownerRole: string
  verificationPage: string
  mail: MailAdapter
  from: string
  rateLimit(email: string): Promise<boolean>
  pepper: PepperBinding
}

export interface EmailOwnership {
  /** Send the proof to the supplied mailbox. Do not expose proof in the response. */
  issue(email: string): Promise<{ validUntilMs: number }>
  verify(proof: string): Promise<VerifiedEmailOwner | null>
  currentAuthority(owner: VerifiedEmailOwner, mode: EmailOwnershipMode): SQL
  provisionPostgres<S extends Record<string, unknown>>(
    tx: PostgresTransaction<S>, owner: VerifiedEmailOwner, password: string,
  ): Promise<void>
  prepareD1(db: Pick<D1Client, 'prepare'>, owner: VerifiedEmailOwner, password: string): Promise<readonly D1BatchItem[]>
}

function resultRows<Row>(result: unknown): readonly Row[] {
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) throw new EmailOwnershipError('unavailable')
  return rows as readonly Row[]
}

function verificationPage(value: string): URL {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search) return url
  } catch {
    // Redact the configured URL from validation failures.
  }
  throw new EmailOwnershipConfigError()
}

function singleRow(result: readonly unknown[]): void {
  if (result.length !== 1) throw new EmailOwnershipError('not-current')
}

export function createEmailOwnership(config: EmailOwnershipConfig): EmailOwnership {
  const { db, dialect, scope, ownerRole, from, rateLimit, pepper } = config
  if ((dialect !== 'postgres' && dialect !== 'sqlite') || !scopePattern.test(scope) ||
    !scopePattern.test(ownerRole) || typeof rateLimit !== 'function') throw new EmailOwnershipConfigError()
  const page = verificationPage(config.verificationPage)
  const mail = createMail(config.mail)
  const capabilities = new WeakMap<VerifiedEmailOwner, string>()
  const roles = JSON.stringify([ownerRole])
  const postgres = dialect === 'postgres'
  const now = postgres ? sql`FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint`
    : sql`CAST(unixepoch('now', 'subsec') * 1000 AS INTEGER)`
  const stamp = postgres ? sql`clock_timestamp()` : sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  const noOwner = sql`NOT EXISTS (SELECT 1 FROM ${authUsers})`

  function matching(owner: VerifiedEmailOwner): SQL {
    const digest = capabilities.get(owner)
    if (!digest) throw new EmailOwnershipError('not-current')
    return sql`c.scope = ${scope} AND c.owner_id = ${owner.subjectId} AND c.digest = ${digest}
      AND c.expires_at_ms = ${owner.validUntilMs} AND c.expires_at_ms > ${now}`
  }

  function currentAuthority(owner: VerifiedEmailOwner, mode: EmailOwnershipMode): SQL {
    const current = matching(owner)
    if (mode === 'replay') {
      const lock = postgres ? sql`FOR SHARE OF c, u` : sql.empty()
      return sql`EXISTS (SELECT 1 FROM ${claims} c JOIN ${authUsers} u ON u.id = c.owner_id
        WHERE ${current} AND c.consumed_at_ms IS NOT NULL AND u.email = c.email
          AND u.status = 'active' AND u.roles = ${roles} AND u.session_version = 0 ${lock})`
    }
    if (mode !== 'claim' && mode !== 'commit') throw new EmailOwnershipConfigError()
    const lock = postgres && mode === 'commit' ? sql`FOR UPDATE OF c` : sql.empty()
    return sql`EXISTS (SELECT 1 FROM ${claims} c WHERE ${current}
      AND c.consumed_at_ms IS NULL AND ${noOwner} ${lock})`
  }

  async function ownerWrites(owner: VerifiedEmailOwner, password: string): Promise<readonly [SQL, SQL]> {
    const current = matching(owner)
    if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new EmailOwnershipError('invalid')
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
      if (email.length > 254 || !emailPattern.test(email)) throw new EmailOwnershipError('invalid')
      try {
        if (!await rateLimit(email)) throw new EmailOwnershipError('rate-limited')
        const proof = generateOpaqueToken()
        const digest = await hashToken(proof)
        const [row] = resultRows<{ expires_at_ms: number | string }>(await db.execute(sql`
          INSERT INTO ${claims} (scope, email, digest, owner_id, issued_at_ms, expires_at_ms)
          SELECT ${scope}, ${email}, ${digest}, ${crypto.randomUUID()}, ${now}, ${now} + ${challengeLifetimeMs}
          WHERE ${noOwner}
          ON CONFLICT (scope, email) DO UPDATE SET digest = excluded.digest,
            issued_at_ms = excluded.issued_at_ms, expires_at_ms = excluded.expires_at_ms
          WHERE ${claims}.consumed_at_ms IS NULL
            AND ${claims}.issued_at_ms <= excluded.issued_at_ms - ${resendIntervalMs}
          RETURNING expires_at_ms`))
        if (!row) throw new EmailOwnershipError('rate-limited')
        const link = new URL(page)
        link.hash = new URLSearchParams({ proof }).toString()
        await mail.send({ from, to: email, subject: 'Verify ownership', text: `Verify your email to continue setup:\n\n${link.href}` })
        return { validUntilMs: Number(row.expires_at_ms) }
      } catch (error) {
        if (error instanceof EmailOwnershipError) throw error
        throw new EmailOwnershipError('unavailable')
      }
    },

    async verify(proof) {
      if (typeof proof !== 'string' || !proofPattern.test(proof)) return null
      const digest = await hashToken(proof)
      const [row] = resultRows<{ owner_id: string; expires_at_ms: number | string }>(await db.execute(sql`
        SELECT owner_id, expires_at_ms FROM ${claims}
        WHERE scope = ${scope} AND digest = ${digest} AND expires_at_ms > ${now}`))
      if (!row) return null
      const owner = Object.freeze({ [ownerBrand]: true as const, subjectId: row.owner_id, validUntilMs: Number(row.expires_at_ms) })
      capabilities.set(owner, digest)
      return owner
    },

    currentAuthority,

    async provisionPostgres(tx, owner, password) {
      if (!postgres) throw new EmailOwnershipError('unavailable')
      getTransactionIdentity(tx)
      const [write, consume] = await ownerWrites(owner, password)
      await tx.execute(sql`LOCK TABLE ${authUsers} IN SHARE ROW EXCLUSIVE MODE`)
      singleRow(await tx.execute(write))
      singleRow(await tx.execute(consume))
    },

    async prepareD1(client, owner, password) {
      if (postgres) throw new EmailOwnershipError('unavailable')
      const [write, consume] = await ownerWrites(owner, password)
      return [client.prepare(write), client.prepare(d1AssertPreviousChanges()), client.prepare(consume),
        client.prepare(d1AssertPreviousChanges())]
    },
  }
}
