import { postgresCommand, stopPostgres, trackPostgresPool } from '../tooling/pg-template/index.js'
import { createI18n, t } from '@openprim/i18n'
import { dir } from '@openprim/i18n/rtl'
import { formatCurrency } from '@openprim/i18n/format'
import { plural } from '@openprim/i18n/plural'
import { decryptSecret, encryptSecret } from '@openprim/util/crypto'
import { generateOpaqueToken, hashToken, verifyToken } from '@openprim/util/tokens'
import { hashPassword, verifyPassword } from '@openprim/util/password'
import { createPgliteClient } from '@openprim/db/pglite'
import assert from 'node:assert'
import {
  validatePaletteSet,
  validateContrast,
  validateContrastTokens,
  resolveActiveTheme,
  applyTheme,
  themeToCss,
  ThemeResolutionError,
} from '@openprim/ui-tokens/theme-engine'

const i18n = createI18n({
  locales: ['he', 'en'],
  defaultLocale: 'he',
  messages: { he: { hi: 'שלום {name}' }, en: { hi: 'Hi {name}' } },
})

assert.equal(t(i18n, 'he', 'hi', { name: 'דנה' }), 'שלום דנה')
assert.equal(t(i18n, 'en', 'hi', { name: 'Dana' }), 'Hi Dana')
assert.equal(dir('he'), 'rtl')
assert.equal(dir('en'), 'ltr')
assert.ok(formatCurrency('he', 99, 'ILS').includes('₪'))
assert.equal(plural('en', 1, { one: '{count} item', other: '{count} items' }), '1 item')
console.log('SMOKE PASS: t, rtl, format, plural all work via subpath imports')

// @openprim/util — cross-package subpath imports resolve through exports → dist
const utilKeyB64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(0x42)))
const wrongKeyB64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(0x99)))
const cipher = await encryptSecret('harness-secret', utilKeyB64)
assert.equal(await decryptSecret(cipher, utilKeyB64), 'harness-secret')
await assert.rejects(() => decryptSecret(cipher, wrongKeyB64))

const token = generateOpaqueToken()
const tokenHash = await hashToken(token)
assert.equal(await verifyToken(token, tokenHash), true)

const stored = await hashPassword('harness-password')
assert.equal(await verifyPassword('harness-password', stored), true)

console.log(
  'SMOKE PASS: util crypto round-trip, wrong-key reject, tokens verify, password verify',
)

// @openprim/db — cross-package subpath import resolves through exports → dist
const db = createPgliteClient()
await db.$client.exec(
  'CREATE TABLE smoke_items (id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY, name text NOT NULL)',
)
await db.$client.exec("INSERT INTO smoke_items (name) VALUES ('smoke')")
const smokeRows = await db.$client.query('SELECT name FROM smoke_items')
assert.equal(smokeRows.rows[0]?.name, 'smoke')
console.log('SMOKE PASS: db/pglite round-trip via package import')

// @openprim/jobs — registry dispatch + cf-queues consume ack path
import { createJobRegistry } from '@openprim/jobs'
import { consume } from '@openprim/jobs/cf-queues'

const jobsRegistry = createJobRegistry()
let jobsHandlerRan = false
let jobsAcked = false
jobsRegistry.register('smoke-job', {
  '~standard': {
    version: 1,
    vendor: 'smoke',
    validate: (value) => ({ value }),
  },
}, async () => {
  jobsHandlerRan = true
})

await consume(
  jobsRegistry,
  {
    queue: 'smoke',
    messages: [{
      id: 'smoke-1',
      timestamp: new Date(),
      body: { type: 'smoke-job', payload: { ok: true } },
      attempts: 1,
      ack() { jobsAcked = true },
      retry() {},
    }],
    retryAll() {},
    ackAll() {},
  },
  {},
)
assert.equal(jobsHandlerRan, true)
assert.equal(jobsAcked, true)
console.log('SMOKE PASS: jobs registry dispatch + consume ack via package import')

// @openprim/cache — getOrSet miss→hit + single-flight coalesce
import { createCache } from '@openprim/cache'
import { createMemoryBackend } from '@openprim/cache/memory'

const smokeCache = createCache(createMemoryBackend())
let smokeCacheLoaderCalls = 0
const smokeCacheValue = await smokeCache.getOrSet('smoke:hit', async () => {
  smokeCacheLoaderCalls++
  return { n: smokeCacheLoaderCalls }
})
assert.deepEqual(smokeCacheValue, { n: 1 })
assert.deepEqual(await smokeCache.get('smoke:hit'), { n: 1 })

let smokeCoalesceCalls = 0
const smokeCoalesce = await Promise.all(
  Array.from({ length: 5 }, () =>
    smokeCache.getOrSet('smoke:coalesce', async () => {
      smokeCoalesceCalls++
      return 'shared'
    }),
  ),
)
assert.equal(smokeCoalesceCalls, 1)
for (const value of smokeCoalesce) {
  assert.equal(value, 'shared')
}
console.log('SMOKE PASS: cache getOrSet miss→hit + single-flight coalesce via package import')

// @openprim/mail — fake capture adapter round-trip (seam, no provider/network)
import { createMail } from '@openprim/mail'

/** @type {import('@openprim/mail').MailMessage | undefined} */
let capturedMailMessage
const fakeMailAdapter = {
  /** @param {import('@openprim/mail').MailMessage} msg */
  async send(msg) {
    capturedMailMessage = structuredClone(msg)
    return { id: 'fake-mail-1', provider: 'fake' }
  },
}

const smokeMailMessage = {
  from: 'smoke@example.com',
  to: 'recipient@example.com',
  subject: 'Smoke test',
  text: 'Hello from harness',
  idempotencyKey: 'smoke-idem-1',
}

const mail = createMail(fakeMailAdapter)
const mailResult = await mail.send(smokeMailMessage)
assert.equal(mailResult.id, 'fake-mail-1')
assert.equal(mailResult.provider, 'fake')
assert.deepEqual(capturedMailMessage, smokeMailMessage)
console.log('SMOKE PASS: mail createMail fake adapter captures MailMessage round-trip')

// @openprim/auth — offline custom engine: forged/expired → null; valid → principal; pepper password round-trip
import { createAuth } from '@openprim/auth'
import {
  createCustomEngine,
  hashPassword as hashAuthPassword,
  signSession,
} from '@openprim/auth/engine-custom'

const CREATE_AUTH_USERS = `
  CREATE TABLE auth_users (
    id text PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text,
    session_version integer NOT NULL DEFAULT 0,
    roles text NOT NULL DEFAULT '["user"]',
    status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL
  )
`
const CREATE_USER_SESSIONS = `
  CREATE TABLE user_sessions (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES auth_users(id),
    refresh_token_hash text NOT NULL,
    previous_refresh_token_hash text,
    last_refreshed_at timestamptz,
    expires_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'active'
  )
`

const authDb = createPgliteClient()
await authDb.$client.exec(CREATE_AUTH_USERS)
await authDb.$client.exec(CREATE_USER_SESSIONS)

const authPepper = { currentVersion: 'v1', secrets: { v1: 'smoke-pepper-binding' } }
const authEngine = createCustomEngine({
  db: authDb,
  jwtSecrets: ['smoke-jwt-secret'],
  pepper: authPepper,
})
const auth = createAuth(authEngine)

const { userId } = await authEngine.createUser({ email: 'smoke@example.com', password: 'smoke-pass' })
const signedIn = await authEngine.signIn({ email: 'smoke@example.com', password: 'smoke-pass' })

const realSid = signedIn.principal.sessionId

// negative: malformed token → null (structure gate)
await assert.equal(
  await auth.getSession(new Headers({ authorization: 'Bearer not-a-jwt' })),
  null,
)

// negative: FORGED signature — valid structure, real active session row, matching
// sv, future exp, but signed with an attacker secret NOT in jwtSecrets. Every gate
// except HMAC verification would pass, so this isolates signature verification: it
// goes null ONLY because the signature does not verify. (Proves forged-token /
// alg-confusion rejection is real, not masked by an orthogonal check.)
const forgedToken = await signSession(
  { sub: userId, sid: realSid, sv: 0, roles: ['user'] },
  'attacker-wrong-secret',
  900,
)
await assert.equal(await auth.getSession(new Headers({ authorization: `Bearer ${forgedToken}` })), null)

// negative: TIME-EXPIRED — correct secret, real active session row, matching sv,
// but exp in the past. Sig + sv + session-existence all pass, so this isolates the
// stateless expiry check: it goes null ONLY because the token is expired.
const expiredToken = await signSession(
  { sub: userId, sid: realSid, sv: 0, roles: ['user'] },
  'smoke-jwt-secret',
  -120,
)
await assert.equal(await auth.getSession(new Headers({ authorization: `Bearer ${expiredToken}` })), null)

const validPrincipal = await auth.getSession(
  new Headers({ authorization: `Bearer ${signedIn.accessToken}` }),
)
assert.equal(validPrincipal?.userId, signedIn.principal.userId)
assert.equal(validPrincipal?.sessionId, signedIn.principal.sessionId)

const authStored = await hashAuthPassword('smoke-pass', authPepper)
assert.equal(await authEngine.verifyPassword('smoke-pass', authStored), true)

console.log('SMOKE PASS: auth custom engine getSession + pepper password round-trip (offline)')

// @openprim/tenancy — RLS structural floor + fk fail-closed + triad caps + deny missing membership
import { createTenancy, createMemoryTenancyStore } from '@openprim/tenancy'
import { createFkIsolation } from '@openprim/tenancy/isolation-fk'
import { runInTenant, tenantPolicyDDL } from '@openprim/tenancy/isolation-rls'
import { createTriadRbac, triadSchema } from '@openprim/tenancy/rbac-triad'
import { eq, sql } from 'drizzle-orm'
import { bigint, pgTable, text, uuid } from 'drizzle-orm/pg-core'

const TENANT_A = '00000000-0000-4000-8000-00000000a001'
const TENANT_B = '00000000-0000-4000-8000-00000000b002'

const tenancyItems = pgTable('smoke_tenancy_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  label: text('label').notNull(),
})

const tenancyUnregistered = pgTable('smoke_tenancy_public', {
  id: uuid('id').primaryKey().defaultRandom(),
  label: text('label').notNull(),
})

const tenancyDbSchema = { ...triadSchema, smokeItems: tenancyItems, smokePublic: tenancyUnregistered }

const tenancyClient = createPgliteClient({ schema: tenancyDbSchema })
await tenancyClient.$client.exec(`
  CREATE TABLE smoke_tenancy_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    label text NOT NULL
  );
  CREATE TABLE smoke_tenancy_public (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label text NOT NULL
  );
  CREATE TABLE tenancy_permissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key text NOT NULL UNIQUE
  );
  CREATE TABLE tenancy_roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    is_system_role boolean NOT NULL DEFAULT false
  );
  CREATE TABLE tenancy_role_permissions (
    role_id uuid NOT NULL REFERENCES tenancy_roles(id) ON DELETE CASCADE,
    permission_id uuid NOT NULL REFERENCES tenancy_permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
  );
`)

for (const stmt of tenantPolicyDDL('smoke_tenancy_items')) {
  await tenancyClient.$client.exec(stmt)
}
await tenancyClient.$client.exec(`
  CREATE ROLE app_user NOLOGIN;
  GRANT SELECT, INSERT, UPDATE, DELETE ON smoke_tenancy_items TO app_user;
`)

await tenancyClient.insert(tenancyItems).values([
  { tenantId: TENANT_A, label: 'tenant-a' },
  { tenantId: TENANT_B, label: 'tenant-b' },
])

const rlsRows = await runInTenant(
  tenancyClient,
  TENANT_A,
  async (tx) => {
    const raw = await tx.execute(sql`SELECT label FROM smoke_tenancy_items`)
    // A platform-wrapped transaction yields a plain row array; an unwrapped handle yields the
    // driver's `{ rows }` envelope. This file is untyped, so only running it catches the mismatch.
    return Array.isArray(raw) ? raw : raw.rows
  },
  { role: 'app_user' },
)
assert.deepEqual(
  (rlsRows).map((r) => r.label),
  ['tenant-a'],
)

await runInTenant(
  tenancyClient,
  TENANT_A,
  async (tx) => {
    await tx.execute(sql`UPDATE smoke_tenancy_items SET label = 'tenant-a-updated'`)
  },
  { role: 'app_user' },
)
const afterUpdate = await tenancyClient.select().from(tenancyItems)
assert.equal(afterUpdate.find((r) => r.tenantId === TENANT_A)?.label, 'tenant-a-updated')
assert.equal(afterUpdate.find((r) => r.tenantId === TENANT_B)?.label, 'tenant-b')

const unsetRows = await runInTenant(
  tenancyClient,
  '',
  async (tx) => tx.select().from(tenancyItems),
  { role: 'app_user' },
)
assert.deepEqual(unsetRows, [])

const { scopeQuerier } = createFkIsolation({ tables: [tenancyItems] })
const scopedTenancyDb = scopeQuerier(tenancyClient, TENANT_A)
const scopedRows = await scopedTenancyDb
  .select({ label: tenancyItems.label })
  .from(tenancyItems)
assert.deepEqual(scopedRows.map((r) => r.label), ['tenant-a-updated'])

assert.throws(
  () => scopedTenancyDb.select().from(tenancyUnregistered),
  (err) => err != null && err.name === 'ScopeViolationError',
)
assert.throws(
  () => (/** @type {{ execute: unknown }} */ (scopedTenancyDb)).execute,
  (err) => err != null && err.name === 'ScopeViolationError',
)

const triadRbac = createTriadRbac(tenancyClient)
await triadRbac.seedPermissionCatalog()

const store = createMemoryTenancyStore()
const tenancy = createTenancy({
  store,
  isolation: createFkIsolation({ tables: [tenancyItems] }),
  rbac: triadRbac,
})

const tenant = await store.createTenant({
  slug: 'smoke-tenant',
  name: 'Smoke Tenant',
  ownerId: 'owner-smoke',
})
await triadRbac.seedSystemRoles(tenant.id)
await store.addMember({
  tenantId: tenant.id,
  userId: 'admin-user',
  roleKey: 'ADMIN',
  status: 'active',
})

const adminCaps = await tenancy.resolveCapabilities('admin-user', tenant.id)
assert.ok(adminCaps.includes('tasks:read'))
assert.ok(!adminCaps.includes('billing:manage'))

const missingCaps = await tenancy.resolveCapabilities('nobody', tenant.id)
assert.deepEqual(missingCaps, [])

console.log('SMOKE PASS: tenancy RLS structural floor + fk fail-closed + triad caps + missing membership deny')

// @openprim/ledger — both debit shapes + host-column target + double-spend-on-retry regression
import {
  appendEntry,
  debit,
  debitWithRead,
  getBalance,
  ledgerEntries,
  ledgerSchema,
  walletBalances,
} from '@openprim/ledger'

const smokeSubscriptions = pgTable('smoke_subscriptions', {
  tenantId: text('tenant_id').primaryKey(),
  creditBalance: bigint('credit_balance', { mode: 'bigint' }).notNull().default(0n),
})

const smokeWalletBuckets = pgTable('smoke_wallet_buckets', {
  ownerId: text('owner_id').primaryKey(),
  pending: bigint('pending', { mode: 'bigint' }).notNull().default(0n),
  matured: bigint('matured', { mode: 'bigint' }).notNull().default(0n),
})

const ledgerSmokeSchema = {
  ...ledgerSchema,
  smokeSubscriptions,
  smokeWalletBuckets,
}

const ledgerDb = createPgliteClient({ schema: ledgerSmokeSchema })
await ledgerDb.$client.exec(`
  CREATE TABLE ledger_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    delta bigint NOT NULL,
    currency text,
    reason text NOT NULL,
    ref jsonb,
    idempotency_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX ledger_entries_idempotency_key_uq ON ledger_entries (idempotency_key);

  CREATE TABLE wallet_balances (
    owner_id text PRIMARY KEY,
    balance bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT NOW()
  );

  CREATE TABLE smoke_subscriptions (
    tenant_id text PRIMARY KEY,
    credit_balance bigint NOT NULL DEFAULT 0
  );

  CREATE TABLE smoke_wallet_buckets (
    owner_id text PRIMARY KEY,
    pending bigint NOT NULL DEFAULT 0,
    matured bigint NOT NULL DEFAULT 0
  );
`)

const LEDGER_OWNER = 'smoke-wallet-owner'
const LEDGER_TENANT = 'smoke-tenant'
const LEDGER_BUCKET_OWNER = 'smoke-bucket-owner'

await ledgerDb.insert(walletBalances).values({ ownerId: LEDGER_OWNER, balance: 100n })
await ledgerDb.insert(smokeSubscriptions).values({ tenantId: LEDGER_TENANT, creditBalance: 200n })
await ledgerDb.insert(smokeWalletBuckets).values({
  ownerId: LEDGER_BUCKET_OWNER,
  pending: 500n,
  matured: 120n,
})

const walletTarget = { kind: 'wallet', ownerId: LEDGER_OWNER }
const columnTarget = {
  kind: 'column',
  table: smokeSubscriptions,
  where: eq(smokeSubscriptions.tenantId, LEDGER_TENANT),
  balanceColumn: smokeSubscriptions.creditBalance,
}

const smokeDebitInput = {
  key: 'smoke-debit-idem',
  target: walletTarget,
  amount: 25n,
  reason: 'smoke-spend',
}

await ledgerDb.transaction((tx) => debit(tx, smokeDebitInput))
await ledgerDb.transaction((tx) => debit(tx, smokeDebitInput))

assert.equal(await getBalance(ledgerDb, walletTarget), 75n)
const ledgerRowsAfterRetry = await ledgerDb.select({ id: ledgerEntries.id }).from(ledgerEntries)
assert.equal(ledgerRowsAfterRetry.length, 1)

const columnDebit = await ledgerDb.transaction((tx) =>
  debit(tx, {
    key: 'smoke-column-debit',
    target: columnTarget,
    amount: 50n,
    reason: 'smoke-reserve',
  }),
)
assert.equal(columnDebit.balance, 150n)
assert.equal(await getBalance(ledgerDb, columnTarget), 150n)

class SmokeBucketInsufficientError extends Error {}

const bucketDebit = await ledgerDb.transaction((tx) =>
  debitWithRead(
    tx,
    {
      key: 'smoke-bucket-debit',
      reason: 'smoke-payout',
      lock: {
        table: smokeWalletBuckets,
        where: eq(smokeWalletBuckets.ownerId, LEDGER_BUCKET_OWNER),
      },
    },
    ([row]) => {
      const matured = row?.matured ?? 0n
      const amount = 40n
      if (matured < amount) throw new SmokeBucketInsufficientError()
      return {
        delta: -amount,
        apply: async (applyTx) => {
          await applyTx
            .update(smokeWalletBuckets)
            .set({ matured: sql`${smokeWalletBuckets.matured} - ${amount}` })
            .where(eq(smokeWalletBuckets.ownerId, LEDGER_BUCKET_OWNER))
        },
      }
    },
  ),
)
assert.equal(bucketDebit.inserted, true)

const [bucketRow] = await ledgerDb
  .select()
  .from(smokeWalletBuckets)
  .where(eq(smokeWalletBuckets.ownerId, LEDGER_BUCKET_OWNER))
assert.equal(bucketRow?.matured, 80n)
assert.equal(bucketRow?.pending, 500n)

const appendSmoke = await ledgerDb.transaction((tx) =>
  appendEntry(tx, { key: 'smoke-append', delta: 5n, reason: 'smoke-grant' }),
)
assert.equal(appendSmoke.inserted, true)

console.log(
  'SMOKE PASS: ledger debit + debitWithRead + host-column target + double-spend-on-retry regression',
)

// @openprim/tax — date-effective IL rate + exclusive/inclusive agorot math (offline)
import {
  IL_VAT_SCHEDULE,
  applyVat,
  extractVat,
  fromPercent,
  resolveVatRate,
} from '@openprim/tax/rates-table'

const smoke2010Rate = resolveVatRate(IL_VAT_SCHEDULE, '2010-06-15')
assert.equal(smoke2010Rate, fromPercent(16))

const smokeHalfBoundary = applyVat(50n, fromPercent(17))
assert.equal(smokeHalfBoundary.vat, 9n)
assert.equal(smokeHalfBoundary.gross, 59n)

const smokeExclusive = applyVat(10_000n, fromPercent(17))
const smokeInclusive = extractVat(smokeExclusive.gross, fromPercent(17))
assert.equal(smokeExclusive.vat, 1700n)
assert.equal(smokeInclusive.net, 10_000n)
assert.equal(extractVat(applyVat(1234n, fromPercent(17)).gross, fromPercent(17)).net, 1234n)

console.log(
  'SMOKE PASS: tax rates-table historical rate + applyVat/extractVat half-boundary + left-inverse',
)

// @openprim/notifications — fan-out, preferences, dedup, fail-safe (offline fakes)
import { notify } from '@openprim/notifications'
import { createEmailChannel } from '@openprim/notifications/email'
import { createWebPushChannel } from '@openprim/notifications/webpush'

const smokeVapid = {
  subject: 'mailto:smoke@example.com',
  publicKey:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg' +
    'Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', // gitleaks:allow
}
const smokeUaPublic =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx' +
  'aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'

/** @type {import('@openprim/mail').MailMessage | undefined} */
let smokeCapturedMail
const smokeMail = createMail({
  async send(msg) {
    smokeCapturedMail = structuredClone(msg)
    return { id: 'smoke-mail-1', provider: 'fake' }
  },
})
const smokeEmailChannel = createEmailChannel(smokeMail)

let smokeWebpushPosts = 0
const smokeWebpushChannel = createWebPushChannel({
  vapid: smokeVapid,
  ttl: 10,
  fetch: async () => {
    smokeWebpushPosts++
    return new Response(null, { status: 201 })
  },
})

const smokeDedupKeys = new Set()
const smokeDedup = {
  async seen(key) {
    return smokeDedupKeys.has(key)
  },
  async mark(key) {
    smokeDedupKeys.add(key)
  },
}

const smokePrefs = {
  /** @type {string[] | undefined} */
  enabled: ['email', 'webpush'],
  async getEnabledChannels() {
    return this.enabled ?? []
  },
}

const smokeEvent = {
  type: 'order.shipped',
  userId: 'smoke-user',
  dedupKey: 'smoke-notify-1', // gitleaks:allow
  template: { subject: 'Shipped {{id}}', body: 'Order {{id}} is on the way' },
  data: { id: '99' },
  recipients: {
    email: {
      to: 'buyer@example.com',
      from: 'shop@example.com',
      idempotencyKey: 'smoke-notify-1:email',
    },
    webpush: {
      endpoint: 'https://push.example.net/push/smoke',
      keys: { p256dh: smokeUaPublic, auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, // gitleaks:allow
    },
  },
}

const smokeFanOut = await notify(smokeEvent, {
  adapters: [smokeEmailChannel, smokeWebpushChannel],
  preferences: smokePrefs,
  dedup: smokeDedup,
})
assert.equal(smokeFanOut.filter((r) => r.status === 'sent').length, 2)
assert.equal(smokeCapturedMail?.subject, 'Shipped 99')
assert.equal(smokeWebpushPosts, 1)

smokePrefs.enabled = ['email']
const smokeOptOut = await notify(
  { ...smokeEvent, dedupKey: 'smoke-notify-2' }, // gitleaks:allow
  { adapters: [smokeEmailChannel, smokeWebpushChannel], preferences: smokePrefs, dedup: smokeDedup },
)
assert.equal(smokeOptOut.find((r) => r.channel === 'webpush')?.status, 'skipped')
assert.equal(smokeWebpushPosts, 1)

const smokeDup = await notify(smokeEvent, {
  adapters: [smokeEmailChannel],
  preferences: { async getEnabledChannels() { return ['email'] } },
  dedup: smokeDedup,
})
assert.equal(smokeDup[0]?.status, 'deduped')

let smokeSmsThrows = true
const smokeSmsChannel = {
  channel: 'sms',
  async send() {
    if (smokeSmsThrows) throw new Error('sms provider down')
    return { ok: true, id: 'sms-1' }
  },
}
const smokeFailSafe = await notify(
  {
    ...smokeEvent,
    dedupKey: 'smoke-notify-3', // gitleaks:allow
    recipients: { ...smokeEvent.recipients, sms: '+15551234' },
  },
  {
    adapters: [smokeEmailChannel, smokeSmsChannel],
    preferences: { async getEnabledChannels() { return ['email', 'sms'] } },
    dedup: {
      keys: new Set(),
      async seen(key) { return this.keys.has(key) },
      async mark(key) { this.keys.add(key) },
    },
  },
)
assert.equal(smokeFailSafe.find((r) => r.channel === 'email')?.status, 'sent')
assert.equal(smokeFailSafe.find((r) => r.channel === 'sms')?.status, 'failed')

console.log(
  'SMOKE PASS: notifications fan-out + preference opt-out + dedup + fail-safe',
)

// @openprim/notifications/inbox — persisted record store + inbox CHANNEL over the notify() pipeline (db-backed, IDOR-floored)
import { createDbNotificationStore, createInboxChannel, notificationsTableSql, notificationsSchema } from '@openprim/notifications/inbox'
const inboxDb = createPgliteClient({ schema: notificationsSchema })
await inboxDb.$client.exec(notificationsTableSql())
const inboxStore = createDbNotificationStore(inboxDb)
const inboxRec = await inboxStore.put({ userId: 'u-A', title: 'Welcome', body: 'hi', href: '/x' })
assert.equal(inboxRec.readAt, null)
assert.equal(await inboxStore.unreadCount('u-A'), 1)
// IDOR floor: another user's inbox is isolated; cross-user markRead is a silent no-op
await inboxStore.put({ userId: 'u-B', title: 'B-only' })
assert.equal((await inboxStore.list('u-A')).items.every((i) => i.userId === 'u-A'), true)
await inboxStore.markRead('u-A', [inboxRec.id])
assert.equal(await inboxStore.unreadCount('u-A'), 0)
assert.equal(await inboxStore.unreadCount('u-B'), 1) // u-A's markRead never touched u-B
// inbox CHANNEL persists via the store (single send path)
const inboxChannel = createInboxChannel(inboxStore)
const inboxSend = await inboxChannel.send({ subject: 'Reply', body: 'someone replied' }, { userId: 'u-A', href: '/t/1' })
assert.equal(inboxSend.ok, true)
assert.equal(await inboxStore.unreadCount('u-A'), 1) // channel created a fresh unread record
console.log('SMOKE PASS: notifications/inbox store round-trip + IDOR isolation + inbox channel')

// @openprim/uploads — validation leaves + presign adapter (offline, from dist)
import { detectMimeFromMagicBytes } from '@openprim/uploads/magic-bytes'
import { assertSizeLimit, SizeLimitExceededError } from '@openprim/uploads/size-limit'
import { checkStorageQuota } from '@openprim/uploads/quota'
import { presignR2Put } from '@openprim/uploads/presign-s3compat'

const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const BARE_FTYP = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x31,
])

assert.equal(detectMimeFromMagicBytes(JPEG_HEADER), 'image/jpeg')
assert.equal(detectMimeFromMagicBytes(PNG_HEADER), 'image/png')
assert.notEqual(detectMimeFromMagicBytes(PNG_HEADER), 'image/jpeg')
assert.equal(detectMimeFromMagicBytes(BARE_FTYP), null)
assert.equal(
  detectMimeFromMagicBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
  null,
)

assert.throws(() => assertSizeLimit(101, 100), SizeLimitExceededError)
assert.equal(checkStorageQuota(50, 40, 100), true)
assert.equal(checkStorageQuota(70, 40, 100), false)

const smokePresign = await presignR2Put(
  {
    endpoint: 'https://uploads.example.com',
    accessKeyId: 'smoke-access-key',
    secretAccessKey: 'smoke-secret-key',
    region: 'auto',
  },
  'users/smoke/avatar.png',
  'image/png',
  600,
)
const smokePresignUrl = new URL(smokePresign.url)
assert.equal(smokePresign.method, 'PUT')
assert.equal(smokePresignUrl.pathname, '/users/smoke/avatar.png')
assert.equal(smokePresignUrl.searchParams.get('X-Amz-Expires'), '600')
const smokeSignedHeaders = (smokePresignUrl.searchParams.get('X-Amz-SignedHeaders') ?? '')
  .split(';')
  .map((part) => part.trim().toLowerCase())
assert.ok(smokeSignedHeaders.includes('content-type'))

console.log(
  'SMOKE PASS: uploads magic-bytes + AVIF-brand + size-limit + quota + presign single-key PUT',
)

// @openprim/util/fts — injection + XSS + rank leaves
import { sanitizeTsquery } from '@openprim/util/fts/sanitize-tsquery'
import { buildSafeHeadlineHtml, HEADLINE_OPTS } from '@openprim/util/fts/safe-headline'
import { chooseRankFn } from '@openprim/util/fts/rank'
import { searchEntities } from '@openprim/search'

assert.equal(sanitizeTsquery('&|!():*<>'), '')
assert.equal(sanitizeTsquery('foo bar'), 'foo:* & bar:*')
assert.equal(chooseRankFn(true), 'ts_rank_cd')
assert.equal(chooseRankFn(false), 'ts_rank')

const smokeHeadline = buildSafeHeadlineHtml(
  `${HEADLINE_OPTS.StartSel}<script>x</script>${HEADLINE_OPTS.StopSel}`,
)
assert.ok(smokeHeadline.includes('<mark>'))
assert.ok(smokeHeadline.includes('&lt;script&gt;'))

const smokeSearch = await searchEntities(
  {
    posts: async () => ({ hits: [{ entityType: 'posts', id: 'p1', rank: 1 }], total: 1 }),
  },
  { query: 'smoke', ctx: { ok: true }, limit: 5 },
)
assert.equal(smokeSearch.groups.length, 1)
assert.equal(smokeSearch.nextCursor, null)

console.log('SMOKE PASS: util/fts leaves + search federation seam')

// @openprim/util/datetime + /timezone — civil-date resolution + IANA validation leaves
import { civilDateInZone, InvalidTimeZoneError } from '@openprim/util/datetime'
import {
  groupTimezonesByContinent,
  isValidTimezone,
  listSupportedTimezones,
  UTC,
} from '@openprim/util/timezone'

// same instant → different civil dates across zones (proves the zone is respected, not UTC-baked)
const smokeDtInstant = new Date('2026-06-15T11:30:00Z')
assert.equal(civilDateInZone(smokeDtInstant, 'UTC'), '2026-06-15')
assert.equal(civilDateInZone(smokeDtInstant, 'Pacific/Kiritimati'), '2026-06-16')
assert.equal(civilDateInZone(smokeDtInstant, 'Etc/GMT+12'), '2026-06-14')
assert.throws(() => civilDateInZone(smokeDtInstant, 'Not/AZone'), InvalidTimeZoneError)

assert.equal(isValidTimezone('Asia/Jerusalem'), true)
assert.equal(isValidTimezone(UTC), true)
assert.equal(isValidTimezone('Not/AZone'), false)
assert.equal(isValidTimezone(''), false)
const smokeTzList = listSupportedTimezones()
assert.ok(smokeTzList.length > 0)
assert.ok(smokeTzList.includes('Asia/Jerusalem'))
assert.equal(smokeTzList, listSupportedTimezones()) // memoized same reference
const smokeGrouped = groupTimezonesByContinent(['Europe/Paris', 'Asia/Tokyo', UTC])
assert.deepEqual(smokeGrouped.Europe, ['Europe/Paris'])
assert.deepEqual(smokeGrouped.Other, ['UTC'])

console.log(
  'SMOKE PASS: util datetime zone-respecting civil-date + timezone validate/list/group via subpath imports',
)

// @openprim/seo — subpath imports + JSON-LD security-union regression (dist harness)
import { serializeJsonLd, renderJsonLdScript } from '@openprim/seo/jsonld'
import { renderSitemapIndex, renderUrlSet } from '@openprim/seo/sitemap'
import { isIndexable, robotsValue } from '@openprim/seo/gate'
import { getCanonicalOrigin } from '@openprim/seo/canonical'
import { buildHrefLangs } from '@openprim/seo/hreflang'
import { buildRobotsTxt } from '@openprim/seo/robots'

const smokeJsonLdPayload = { trap: `</script><!--&${'\u2028'}${'\u2029'}` }
const smokeSerialized = serializeJsonLd(smokeJsonLdPayload)
assert.ok(!smokeSerialized.includes('<'))
assert.ok(!smokeSerialized.includes('\u2028'))
assert.ok(!smokeSerialized.includes('\u2029'))
const smokeScript = renderJsonLdScript(smokeJsonLdPayload)
assert.ok(!smokeScript.includes('</script><script'))

const smokeIndex = renderSitemapIndex([{ loc: 'https://example.com/sitemap-1.xml' }])
assert.ok(smokeIndex.includes('<sitemapindex'))
const smokeUrlset = renderUrlSet([{ loc: 'https://example.com/' }])
assert.ok(smokeUrlset.includes('<urlset'))

const smokeIndexable = isIndexable({ indexingEnabled: true }, { published: true })
assert.equal(robotsValue(smokeIndexable), 'index,follow')

assert.equal(
  getCanonicalOrigin({ customDomain: 'c.example.com', subdomain: 't', baseDomain: 'platform.test' }),
  'https://c.example.com',
)

const smokeHreflangs = buildHrefLangs(['en', 'he'], 'en', (l) => `https://example.com/${l}`)
assert.ok(smokeHreflangs.some((l) => l.hreflang === 'x-default'))

const smokeRobots = buildRobotsTxt({
  sitemapUrl: 'https://example.com/sitemap.xml',
  disallowPaths: ['/admin'],
})
assert.ok(smokeRobots.includes('Sitemap: https://example.com/sitemap.xml'))
assert.ok(smokeRobots.includes('Disallow: /admin'))

console.log('SMOKE PASS: seo leaves + JSON-LD security-union regression via package imports')

// @openprim/ai — core fallback seam + no-cost usage boundary (dist harness)
import {
  RateLimitError,
  executeWithFallback,
} from '@openprim/ai'
import { makeOpenAiCompatAdapter } from '@openprim/ai/openai-compat'
import { makeAnthropicAdapter } from '@openprim/ai/anthropic'

const smokeAiReq = {
  model: 'smoke-model',
  messages: [{ role: 'user', content: 'smoke' }],
}

const smokeRateLimitAdapter = {
  provider: 'smoke-429',
  async call() {
    throw new RateLimitError('429', 'smoke-429')
  },
}

const smokeOkAdapter = {
  provider: 'smoke-ok',
  async call() {
    return {
      content: 'smoke-ok',
      model: 'smoke-model',
      provider: 'smoke-ok',
      usage: { promptTokens: 3, completionTokens: 2 },
    }
  },
}

const smokeAiResult = await executeWithFallback(smokeAiReq, [
  { adapter: smokeRateLimitAdapter },
  { adapter: smokeOkAdapter },
])
assert.equal(smokeAiResult.content, 'smoke-ok')
assert.equal(smokeAiResult.usage.promptTokens, 3)
assert.equal(smokeAiResult.usage.completionTokens, 2)
for (const costKey of ['cost', 'price', 'credits', 'costUsd', 'neurons']) {
  assert.equal(costKey in smokeAiResult.usage, false)
}

assert.equal(typeof makeOpenAiCompatAdapter, 'function')
assert.equal(typeof makeAnthropicAdapter, 'function')

console.log('SMOKE PASS: ai executeWithFallback fall-through + usage has no cost field')

// @openprim/realtime/server — Workers helpers (dist harness)
import { timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'

{
  const subtle = globalThis.crypto.subtle
  subtle.timingSafeEqual ??= (a, b) =>
    nodeTimingSafeEqual(Buffer.from(a), Buffer.from(b))

  const {
    acceptHibernatable,
    broadcastFrame,
    computeOffline,
    makeQueueConsumer,
    publishEvent,
    verifyInternalSecret,
  } = await import('@openprim/realtime/server')

  const sockets = new Map()
  const ctx = {
    acceptWebSocket(ws, tags) {
      sockets.set(ws, tags ?? [])
    },
    getWebSockets(tag) {
      if (tag) {
        return [...sockets.entries()]
          .filter(([, tags]) => tags.includes(tag))
          .map(([ws]) => ws)
      }
      return [...sockets.keys()]
    },
  }

  function fakeWs() {
    return {
      sent: [],
      send(data) {
        this.sent.push(data)
      },
      serializeAttachment() {},
      deserializeAttachment() {
        return undefined
      },
    }
  }

  const u1 = fakeWs()
  const u2 = fakeWs()
  acceptHibernatable(ctx, u1, { tags: ['u1'] })
  acceptHibernatable(ctx, u2, { tags: ['u2'] })

  broadcastFrame(ctx, '{"v":1,"type":"secret"}', { targetTag: 'u1' })
  assert.deepEqual(u1.sent, ['{"v":1,"type":"secret"}'])
  assert.deepEqual(u2.sent, [])

  u1.sent.length = 0
  u2.sent.length = 0
  broadcastFrame(ctx, '{"v":1,"type":"all"}')
  assert.deepEqual(u1.sent, ['{"v":1,"type":"all"}'])
  assert.deepEqual(u2.sent, ['{"v":1,"type":"all"}'])

  const publishInput = { type: 'ping', scope: 'tenant-1', payload: { ok: true } }
  const frozen = structuredClone(publishInput)
  const queued = []
  await publishEvent({ send: async (body) => queued.push(body) }, publishInput)
  assert.deepEqual(publishInput, frozen)
  assert.ok(queued[0]?.id)
  assert.ok(queued[0]?.timestamp)

  const secret = 'realtime-smoke-internal-secret'
  assert.equal(verifyInternalSecret(secret, secret), true)
  assert.equal(verifyInternalSecret('realtime-smoke-internal-wrong', secret), false)
  assert.equal(verifyInternalSecret('short', secret), false)

  let dispatchCount = 0
  const consumer = makeQueueConsumer(async () => {
    dispatchCount++
  })
  const okMsg = {
    id: '1',
    timestamp: new Date(),
    body: queued[0],
    attempts: 1,
    ack: () => {
      okMsg._acked = true
    },
    retry: () => {
      okMsg._retried = true
    },
    _acked: false,
    _retried: false,
  }
  await consumer({ queue: 'realtime', messages: [okMsg], retryAll() {}, ackAll() {} }, {})
  assert.equal(dispatchCount, 1)
  assert.equal(okMsg._acked, true)
  assert.equal(okMsg._retried, false)

  let failDispatchCount = 0
  const failConsumer = makeQueueConsumer(async () => {
    failDispatchCount++
    throw new Error('unreachable')
  })
  const failMsg = {
    id: '2',
    timestamp: new Date(),
    body: queued[0],
    attempts: 1,
    ack: () => {
      failMsg._acked = true
    },
    retry: () => {
      failMsg._retried = true
    },
    _acked: false,
    _retried: false,
  }
  await failConsumer({ queue: 'realtime', messages: [failMsg], retryAll() {}, ackAll() {} }, {})
  assert.equal(failDispatchCount, 1)
  assert.equal(failMsg._retried, true)
  assert.equal(failMsg._acked, false)

  assert.deepEqual(computeOffline(['u1', 'u2', 'u3'], new Set(['u2'])), ['u1', 'u3'])
}

console.log(
  'SMOKE PASS: realtime/server no-leak broadcast + secret + queue ack/retry + computeOffline',
)

// ── @openprim/billing — settle/refund funnels + webhook ingest via packaged dist ──
import {
  confirmRefund,
  idempotencyKey,
  ingestWebhook,
  RefundExceedsPaidError,
  refundCharge,
  settleCharge,
  WebhookVerificationError,
} from '@openprim/billing'
import { stripe as makeStripeAdapter } from '@openprim/billing/stripe'

{
  // Real ledger seam over the SAME pglite db → proves billing/dist → ledger/dist → pglite
  // composition through the packaged exports maps (the L2 pilot's whole point), not a fake.
  const billingLedger = { appendEntry }
  assert.equal(appendEntry.knowsSameAs, true) // billing refuses a ledger without it, so the build has to keep it
  const billingDb = ledgerDb
  const entriesByKey = (key) =>
    ledgerDb
      .select({ delta: ledgerEntries.delta })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, key))

  const fakeProvider = (over) => ({
    provider: 'smoke',
    emitsInvoiceOnCharge: false,
    async charge() {
      throw new Error('charge not configured')
    },
    async refund() {
      throw new Error('refund not configured')
    },
    async parseWebhook() {
      throw new Error('parseWebhook not configured')
    },
    ...over,
  })
  const webhookReq = () => new Request('https://smoke/webhook', { method: 'POST', body: '{}' })

  // Durable charge-intent store (floor #6 / 0587629): the host owns the table, billing owns the
  // contract. In-memory analogue of the atomic single-winner claim — persists ACROSS settles so a
  // same-chargeKey replay claims 'settled' and short-circuits before the provider. Built once per
  // deps bag (the replay in (b) reuses settleDeps, so it must see the same durable store).
  const makeIntentStore = () => {
    const intents = new Map()
    return {
      async claimIntent(chargeKey, intent) {
        const existing = intents.get(chargeKey)
        if (existing) return existing.status === 'settled' ? 'settled' : 'pending'
        intents.set(chargeKey, { status: 'pending', amount: intent.amount, currency: intent.currency })
        return 'won'
      },
      async recordProviderRef(chargeKey, providerRef) {
        const row = intents.get(chargeKey)
        if (row) row.providerRef = providerRef
      },
      async markIntentSettled(chargeKey) {
        const row = intents.get(chargeKey)
        if (row) row.status = 'settled'
      },
      async listUnsettledIntents() {
        return [...intents.entries()]
          .filter(([, v]) => v.status === 'pending')
          .map(([chargeKey, v]) => ({ chargeKey, providerRef: v.providerRef, amount: v.amount, currency: v.currency }))
      },
    }
  }

  // (a) client-action charge surfaces clientSecret and posts NOTHING to the ledger
  const caResult = await settleCharge(
    { chargeKey: 'smoke-ord-ca', amount: 1000, currency: 'usd' },
    {
      provider: fakeProvider({
        async charge() {
          return {
            kind: 'requires_client_action',
            chargeKey: 'smoke-ord-ca',
            providerRef: 'pi_ca',
            clientSecret: 'cs_ca',
          }
        },
      }),
      ledger: billingLedger,
      db: billingDb,
      intentStore: makeIntentStore(),
    },
  )
  assert.equal(caResult.kind, 'requires_client_action')
  assert.equal(caResult.clientSecret, 'cs_ca')
  assert.equal((await entriesByKey(idempotencyKey(['charge', 'smoke-ord-ca']))).length, 0)

  // (b) sync settle funnels to the ledger EXACTLY ONCE (namespaced key); replay no-ops
  const settleDeps = {
    provider: fakeProvider({
      async charge() {
        return { kind: 'settled', chargeKey: 'smoke-ord-1', providerRef: 'p1', amount: 10000 }
      },
    }),
    ledger: billingLedger,
    db: billingDb,
    intentStore: makeIntentStore(), // ONE durable store across settle + replay (floor #6)
  }
  const chargeReq = { chargeKey: 'smoke-ord-1', amount: 10000, currency: 'ils' }
  const sResult = await settleCharge(chargeReq, settleDeps)
  assert.equal(sResult.kind, 'settled')
  const chargeKey1 = idempotencyKey(['charge', 'smoke-ord-1'])
  const settle1 = await entriesByKey(chargeKey1)
  assert.equal(settle1.length, 1)
  assert.equal(settle1[0].delta, 10000n)
  await settleCharge(chargeReq, settleDeps) // replay → namespaced-key dedup
  assert.equal((await entriesByKey(chargeKey1)).length, 1)

  // (c) async settlement webhook, claim WON → confirmSettlement posts once, dispatch once, markProcessed
  const marked = []
  let wonDispatch = 0
  const wonRes = await ingestWebhook(webhookReq(), {
    provider: fakeProvider({
      async parseWebhook() {
        return {
          eventId: 'smoke-evt-1',
          kind: 'settlement',
          chargeKey: 'smoke-ord-wh',
          providerRef: 'pi_wh',
          amount: 7000,
        }
      },
    }),
    dedupStore: {
      async claim() {
        return 'won'
      },
      async markProcessed(id) {
        marked.push(id)
      },
    },
    dispatch: async () => {
      wonDispatch += 1
    },
    ledger: billingLedger,
    db: billingDb,
  })
  assert.equal(wonRes.status, 200)
  assert.equal(wonDispatch, 1)
  assert.deepEqual(marked, ['smoke:settlement:pi_wh:smoke-ord-wh', 'smoke-evt-1']) // the payment first, then its event
  assert.equal((await entriesByKey(idempotencyKey(['charge', 'smoke-ord-wh']))).length, 1)

  // (c′) cross-path convergence — a LATE settlement webhook (claim WON) for the SAME
  // chargeKey the sync settleCharge (b) already posted → confirmSettlement no-ops on the
  // namespaced ledger key → still EXACTLY ONE row over the real ledger (sync + async funnel
  // converge — the L2-pilot money property the real-ledger venue uniquely proves).
  let crossPathDispatch = 0
  const crossPathRes = await ingestWebhook(webhookReq(), {
    provider: fakeProvider({
      async parseWebhook() {
        return {
          eventId: 'smoke-evt-crosspath',
          kind: 'settlement',
          chargeKey: 'smoke-ord-1',
          providerRef: 'pi_crosspath',
          amount: 10000,
        }
      },
    }),
    dedupStore: {
      async claim() {
        return 'won'
      },
      async markProcessed() {},
    },
    dispatch: async () => {
      crossPathDispatch += 1
    },
    ledger: billingLedger,
    db: billingDb,
  })
  assert.equal(crossPathRes.status, 200)
  assert.equal(crossPathDispatch, 1) // claim won → dispatch ran (host dedups on eventId)
  const crossPathRows = await entriesByKey(chargeKey1)
  assert.equal(crossPathRows.length, 1) // converged — no second post for the same chargeKey
  assert.equal(crossPathRows[0].delta, 10000n)

  // (c2) M5 claim floor — claim LOST → zero dispatch, zero post, still 200
  let lostDispatch = 0
  const lostRes = await ingestWebhook(webhookReq(), {
    provider: fakeProvider({
      async parseWebhook() {
        return {
          eventId: 'smoke-evt-lost',
          kind: 'settlement',
          chargeKey: 'smoke-ord-lost',
          providerRef: 'pi_lost',
          amount: 7000,
        }
      },
    }),
    dedupStore: {
      async claim() {
        return 'lost'
      },
      async markProcessed() {},
    },
    dispatch: async () => {
      lostDispatch += 1
    },
    ledger: billingLedger,
    db: billingDb,
  })
  assert.equal(lostRes.status, 200)
  assert.equal(lostDispatch, 0)
  assert.equal((await entriesByKey(idempotencyKey(['charge', 'smoke-ord-lost']))).length, 0)

  // (d) typed webhook verification failure → 400 through the packaged error-class mapping
  const badSigRes = await ingestWebhook(webhookReq(), {
    provider: fakeProvider({
      async parseWebhook() {
        throw new WebhookVerificationError('bad signature')
      },
    }),
    dedupStore: {
      async claim() {
        return 'won'
      },
      async markProcessed() {},
    },
    dispatch: async () => {},
    ledger: billingLedger,
    db: billingDb,
  })
  assert.equal(badSigRes.status, 400)

  // (e) refund reversal is module-owned — one reversing entry (distinct refundKey); replay no-ops
  const refundDeps = {
    provider: fakeProvider({
      async refund(req) {
        return {
          kind: 'refunded',
          refundKey: idempotencyKey(['refund', req.chargeKey, 're_smoke']),
          chargeKey: req.chargeKey,
          providerRef: 're_smoke',
          amount: 3000,
        }
      },
    }),
    ledger: billingLedger,
    db: billingDb,
  }
  const refundReq = {
    refundKey: 'smoke-provcall-key',
    chargeKey: 'smoke-ord-1',
    refundId: 're_smoke',
    amount: 3000,
  }
  const rResult = await refundCharge(refundReq, refundDeps)
  assert.equal(rResult.kind, 'refunded')
  const refundKey = idempotencyKey(['refund', 'smoke-ord-1', 're_smoke'])
  const reversal1 = await entriesByKey(refundKey)
  assert.equal(reversal1.length, 1)
  assert.equal(reversal1[0].delta, -3000n) // reversing entry, distinct from the settlement key
  await refundCharge(refundReq, refundDeps) // replay
  assert.equal((await entriesByKey(refundKey)).length, 1)

  // (e′) refund cross-path convergence — a refund WEBHOOK (claim WON) carrying the SAME
  // canonical `re_`-derived refundKey as the sync refundCharge (e) → confirmRefund no-ops on
  // the ledger refund key → still EXACTLY ONE reversal over the real ledger (sync + webhook
  // converge on the provider-canonical refund id — floor #5, the under/double-reversal bug).
  const refundWebhookRes = await ingestWebhook(webhookReq(), {
    provider: fakeProvider({
      async parseWebhook() {
        return {
          eventId: 'smoke-evt-refund-wh',
          kind: 'refund',
          refundKey,
          chargeKey: 'smoke-ord-1',
          providerRef: 're_smoke',
          amount: 3000,
        }
      },
    }),
    dedupStore: {
      async claim() {
        return 'won'
      },
      async markProcessed() {},
    },
    dispatch: async () => {},
    ledger: billingLedger,
    db: billingDb,
  })
  assert.equal(refundWebhookRes.status, 200)
  const reversalAfterWebhook = await entriesByKey(refundKey)
  assert.equal(reversalAfterWebhook.length, 1) // converged — one reversal across both paths
  assert.equal(reversalAfterWebhook[0].delta, -3000n)

  // (e2) M8 visible violation — non-positive refund amount → typed 422, never a silent reversal
  let m8Threw = false
  try {
    await confirmRefund(
      idempotencyKey(['refund', 'smoke-ord-1', 're_bad']),
      { chargeKey: 'smoke-ord-1', amount: 0 },
      { ledger: billingLedger, db: billingDb },
    )
  } catch (err) {
    m8Threw = true
    assert.ok(err instanceof RefundExceedsPaidError)
    assert.equal(err.httpStatus, 422)
  }
  assert.ok(m8Threw)
  assert.equal((await entriesByKey(idempotencyKey(['refund', 'smoke-ord-1', 're_bad']))).length, 0)

  // (f) emitsInvoiceOnCharge routing — provider invoice behavior (Pattern-A flag).
  // The host owns invoice rendering/callbacks. The flag is the invoice-routing driver.
  // Subpaths resolve through the package exports map; core stays SDK-free (see bundle-check).
  assert.equal(typeof makeStripeAdapter, 'function')
  const stripeAdapter = makeStripeAdapter({
    secretKey: 'sk_smoke',
    webhookSecret: 'whsec_smoke',
    stripe: {}, // injected stub → skips real `new Stripe` construction (flag is static)
  })
  assert.equal(stripeAdapter.emitsInvoiceOnCharge, false)
}

console.log(
  'SMOKE PASS: billing settle/refund funnels exactly-once (sync+async+replay+cross-path) + claim-gate + verify-400 + over-refund-422 + invoice-flag routing',
)

// ── @openprim/marketing — compliance floor over the REAL self-managed composition (dist harness) ──
import {
  buildRfc8058Headers,
  confirmDoubleOptIn as confirmMarketingOptIn,
  createMemoryComplianceStore as createMarketingComplianceStore,
  recordTrackingConsent,
  validatePreSendLegalGate,
} from '@openprim/marketing'
import { makeSelfManagedAdapter } from '@openprim/marketing/self-managed'
import { makeBrevoAdapter as makeMarketingBrevoAdapter } from '@openprim/marketing/brevo'
import { createAutomation as createMarketingAutomation } from '@openprim/marketing/automation'

{
  const marketingLegal = {
    region: 'EU',
    oneClickUnsubscribeUrl: 'https://news.example/unsub?id=1',
    legal: {
      spf: true,
      dkim: true,
      dmarc: true,
      physicalPostalAddress: '1 Market St, Tel Aviv',
      advertisingLabel: 'Ad',
    },
  }

  // (a) pre-send legal gate matrix — each missing declaration blocks with its typed code; valid passes
  const goodLegal = () => structuredClone(marketingLegal)
  assert.doesNotThrow(() => validatePreSendLegalGate(goodLegal()))
  const blockedBy = (mutate, code) => {
    const ctx = goodLegal()
    mutate(ctx)
    assert.throws(
      () => validatePreSendLegalGate(ctx),
      (err) => err?.name === 'ComplianceError' && err.code === code,
      `expected legal gate to block with ${code}`,
    )
  }
  blockedBy((c) => { c.legal.spf = false }, 'missing-domain-auth')
  blockedBy((c) => { c.legal.dkim = false }, 'missing-domain-auth')
  blockedBy((c) => { c.legal.dmarc = false }, 'missing-domain-auth')
  blockedBy((c) => { c.legal.physicalPostalAddress = '   ' }, 'missing-postal-address')
  blockedBy((c) => { c.legal.advertisingLabel = '' }, 'missing-advertising-label')
  blockedBy((c) => { c.region = 'IL' }, 'missing-il-promotional-label') // 'Ad' lacks פרסומת
  const ilCtx = goodLegal()
  ilCtx.region = 'IL'
  ilCtx.legal.advertisingLabel = 'מבצע פרסומת'
  assert.doesNotThrow(() => validatePreSendLegalGate(ilCtx)) // IL passes once the Hebrew label is present

  // (b) RFC 8058 one-click headers present for a valid URL; refused when empty
  const rfc = buildRfc8058Headers(marketingLegal.oneClickUnsubscribeUrl)
  assert.equal(rfc['List-Unsubscribe'], `<${marketingLegal.oneClickUnsubscribeUrl}>`)
  assert.equal(rfc['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  assert.throws(
    () => buildRfc8058Headers('   '),
    (err) => err?.name === 'ComplianceError' && err.code === 'missing-unsubscribe-url',
  )

  // (c) real self-managed composition: sendCampaign → compliance core → mail.send (captured)
  const marketingStore = createMarketingComplianceStore({
    suppressed: [
      { email: 'blocked@example.com', reason: 'unsubscribe', suppressedAt: '2026-01-01T00:00:00.000Z' },
    ],
  })
  await confirmMarketingOptIn(marketingStore, 'keep@example.com', 'EU')
  await recordTrackingConsent(marketingStore, 'keep@example.com') // keep → opted-in + tracking-consented
  await confirmMarketingOptIn(marketingStore, 'plain@example.com', 'EU') // plain → opted-in, NO tracking consent
  // 'noconsent@example.com' never opts in → refused under EU; 'blocked@example.com' suppressed → refused

  const marketingCampaign = {
    id: 'mk-camp',
    name: 'Spring',
    subject: 'Spring sale',
    html: '<body><p>Hi</p><a href="https://shop.example/deal">Shop now</a></body>',
    listIds: ['l1'],
  }
  const marketingRecipients = [
    'keep@example.com',
    'noconsent@example.com',
    'blocked@example.com',
    'plain@example.com',
  ]
  const noop = async () => {}
  const selfManagedStore = {
    upsertContact: noop,
    removeContact: noop,
    tagContact: noop,
    async createList(name) { return { id: 'l1', name } },
    async lists() { return [] },
    async saveCampaign() {},
    async getCampaign(id) { return id === marketingCampaign.id ? marketingCampaign : null },
    async getListRecipients() { return marketingRecipients },
    async recordOpen() {},
    async recordClick() {},
    async getStats() { return { opens: 0, clicks: 0, bounces: 0, unsubs: 0 } },
    async createSegment(def) { return { id: 'seg', ...def } },
    async listSegments() { return [] },
    async scheduleCampaign() {},
  }

  const capturedMarketingMail = []
  const selfManaged = makeSelfManagedAdapter({
    from: 'news@example.com',
    mail: {
      async send(msg) {
        capturedMarketingMail.push(structuredClone(msg))
        return { id: `m${capturedMarketingMail.length}`, provider: 'fake' }
      },
    },
    store: selfManagedStore,
    complianceStore: marketingStore,
  })

  const sendResult = await selfManaged.sendCampaign('mk-camp', {
    trackingBaseUrl: 'https://track.example',
    legal: marketingLegal,
  })

  // suppression + consent refusals; only opted-in recipients pass
  assert.deepEqual([...sendResult.sent].sort(), ['keep@example.com', 'plain@example.com'])
  assert.equal(
    sendResult.refused.find((r) => r.email === 'blocked@example.com')?.code,
    'suppressed',
  )
  assert.equal(
    sendResult.refused.find((r) => r.email === 'noconsent@example.com')?.code,
    'unconfirmed-consent',
  )
  assert.equal(capturedMarketingMail.length, 2)

  // RFC 8058 header injected on every compliant send
  for (const msg of capturedMarketingMail) {
    assert.equal(msg.headers['List-Unsubscribe'], `<${marketingLegal.oneClickUnsubscribeUrl}>`)
    assert.equal(msg.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  }

  // tracking off-by-default: consent → open-pixel + click-rewrite; no consent → neither, raw href kept
  const keepMail = capturedMarketingMail.find((m) => m.to === 'keep@example.com')
  const plainMail = capturedMarketingMail.find((m) => m.to === 'plain@example.com')
  assert.ok(keepMail.html.includes('/o/mk-camp/')) // open pixel
  assert.ok(keepMail.html.includes('/c/mk-camp/')) // click redirect
  assert.ok(!keepMail.html.includes('href="https://shop.example/deal"')) // raw href rewritten
  assert.ok(!plainMail.html.includes('/o/mk-camp/'))
  assert.ok(!plainMail.html.includes('/c/mk-camp/'))
  assert.ok(plainMail.html.includes('href="https://shop.example/deal"')) // raw href preserved

  // (c2) HARD FLOOR — a broken legal context aborts the REAL send before ANY recipient: zero escapes.
  // keep@/plain@ are opted-in (eligible) here, so zero-captured proves the pre-send legal gate fires
  // FIRST (whole campaign aborts), not that recipients were individually refused. This is the property
  // the unit matrix + the valid-send path each can't prove alone: that the gate is WIRED into sendCampaign.
  const escaped = []
  const legalFloorAdapter = makeSelfManagedAdapter({
    from: 'news@example.com',
    mail: {
      async send(msg) {
        escaped.push(structuredClone(msg))
        return { id: 'leak', provider: 'fake' }
      },
    },
    store: selfManagedStore,
    complianceStore: marketingStore, // keep@/plain@ opted-in → eligible absent the legal gate
  })
  const brokenLegal = structuredClone(marketingLegal)
  brokenLegal.legal.spf = false // missing domain auth → pre-send legal gate must abort the whole campaign
  await assert.rejects(
    () =>
      legalFloorAdapter.sendCampaign('mk-camp', {
        trackingBaseUrl: 'https://track.example',
        legal: brokenLegal,
      }),
    (err) => err?.name === 'ComplianceError' && err.code === 'missing-domain-auth',
  )
  assert.equal(escaped.length, 0) // zero unlawful sends escaped the legal gate

  // (d) capability authority split: self-managed has no automation → typed throw; brevo says why
  await assert.rejects(
    () => createMarketingAutomation(selfManaged, { name: 'drip', listId: 'l1' }),
    (err) => err?.name === 'UnsupportedOperation' && err.capability === 'automation',
  )
  assert.equal(selfManaged.supports.automation, false)
  const brevo = makeMarketingBrevoAdapter({
    apiKey: 'smoke-key',
    senderEmail: 'news@example.com',
    complianceStore: createMarketingComplianceStore(),
  })
  assert.equal(brevo.supports.automation, false)
  await assert.rejects(
    () => createMarketingAutomation(brevo, { name: 'drip', listId: 'l1' }),
    (err) => err?.name === 'UnsupportedOperation' && err.capability === 'automation' && err.message === brevo.unsupported.automation,
  )

  // (e) syncSuppression flows through listSuppressed for a DB-shaped store with NO `suppressed` array
  const known = [
    { email: 'a@example.com', reason: 'unsubscribe', suppressedAt: '2026-03-01T00:00:00.000Z' },
    { email: 'b@example.com', reason: 'bounce', suppressedAt: '2026-03-02T00:00:00.000Z' },
  ]
  const dbShapedStore = {
    async isSuppressed(email) { return known.some((e) => e.email === email) },
    async getConsent() { return null },
    async setConsent() {},
    async addSuppression() {},
    async listSuppressed() { return known },
  }
  assert.equal('suppressed' in dbShapedStore, false) // not the memory store — the enumerate seam, not a duck-type
  const selfManagedDb = makeSelfManagedAdapter({
    from: 'news@example.com',
    mail: { async send() { return { id: 'x', provider: 'fake' } } },
    store: selfManagedStore,
    complianceStore: dbShapedStore,
  })
  assert.deepEqual(await selfManagedDb.syncSuppression(), known)
}

console.log(
  'SMOKE PASS: marketing legal-gate matrix + legal-gate-aborts-send (zero escapes) + RFC8058 + suppression/consent refusal + tracking-off-default + capability split + listSuppressed enumerate (real self-managed composition)',
)

// @openprim/ui-tokens/theme-engine — validate (good+sub-AA), resolve+apply round-trip,
// override reject, themeToCss system block — all through the packaged dist subpath
{
  const COLORS_LIGHT = {
    fg: '#000000', 'fg-muted': '#1a1a1a', 'fg-subtle': '#595959',
    bg: '#ffffff', surface: '#ffffff', 'surface-raised': '#ffffff',
    border: '#e2e2e2', 'border-strong': '#595959',
    accent: '#1a3a8f', 'accent-fg': '#ffffff',
    success: '#1b5e20', warning: '#8a4b00', danger: '#b00020', info: '#0d47a1',
    'success-fg': '#ffffff', 'warning-fg': '#ffffff', 'danger-fg': '#ffffff', 'info-fg': '#ffffff',
  }
  const COLORS_DARK = {
    fg: '#f5f5f5', 'fg-muted': '#d4d4d4', 'fg-subtle': '#9a9a9a',
    bg: '#121212', surface: '#1e1e1e', 'surface-raised': '#2a2a2a',
    border: '#333333', 'border-strong': '#9a9a9a',
    accent: '#9bb8ff', 'accent-fg': '#0a0a0a',
    success: '#7bdd8e', warning: '#f0c674', danger: '#ff8a8a', info: '#8fb8ff',
    'success-fg': '#0a0a0a', 'warning-fg': '#0a0a0a', 'danger-fg': '#0a0a0a', 'info-fg': '#0a0a0a',
  }
  const SHAPE = {
    'radius-none': '0', 'radius-sm': '0.125rem', 'radius-md': '0.375rem',
    'radius-lg': '0.5rem', 'radius-xl': '0.75rem', 'radius-full': '9999px',
    'font-size-xs': '0.75rem', 'font-size-sm': '0.875rem', 'font-size-base': '1rem',
    'font-size-lg': '1.125rem', 'font-size-xl': '1.25rem', 'font-size-2xl': '1.5rem', 'font-size-3xl': '1.875rem',
    'font-weight-normal': '400', 'font-weight-medium': '500', 'font-weight-semibold': '600', 'font-weight-bold': '700',
  }
  const themePkg = {
    id: 'smoke-theme', name: 'Smoke Theme',
    palettes: [{ id: 'smoke-palette', name: 'Smoke Palette', colors: { light: COLORS_LIGHT, dark: COLORS_DARK } }],
    defaultPaletteId: 'smoke-palette',
    shape: { light: SHAPE, dark: SHAPE },
  }

  // good package: structural + contrast both pass
  assert.equal(validatePaletteSet(themePkg).ok, true)
  assert.equal(validateContrast(themePkg).pass, true)

  // sub-AA package: fails ON A DECLARED PAIR (fg vs bg), naming it
  const badPkg = structuredClone(themePkg)
  badPkg.palettes[0].colors.light.fg = '#cccccc'
  const badReport = validateContrast(badPkg)
  assert.equal(badReport.pass, false)
  assert.ok(badReport.failures.some((f) => f.fg === 'fg' && f.bg === 'bg' && f.required === 4.5))

  // override-persist seam: single-mode checker passes clean, fails a sub-AA override
  assert.equal(validateContrastTokens(COLORS_LIGHT).pass, true)
  assert.equal(validateContrastTokens({ ...COLORS_LIGHT, fg: '#cccccc' }).pass, false)

  // resolve + apply round-trip via a minimal fake element (Node has no DOM)
  const resolved = resolveActiveTheme({
    themes: [themePkg],
    selection: { themeId: 'smoke-theme', paletteId: 'smoke-palette', mode: 'dark' },
    systemPrefersDark: false,
  })
  assert.equal(resolved.ok, true)
  const fakeEl = { dataset: {}, style: { props: {}, setProperty(k, v) { this.props[k] = v } } }
  applyTheme(fakeEl, resolved.value, 'smoke-theme', 'dark')
  assert.equal(fakeEl.dataset.theme, 'smoke-theme')
  assert.equal(fakeEl.dataset.mode, 'dark')
  assert.equal(fakeEl.style.props['--openprim-color-bg'], '#121212')
  assert.equal(fakeEl.style.props['--openprim-radius-sm'], '0.125rem')

  // override rejects on an unknown key → typed resolution error
  const badOverride = resolveActiveTheme({
    themes: [themePkg],
    selection: { themeId: 'smoke-theme', paletteId: 'smoke-palette', mode: 'light', overrides: { nope: 'x' } },
    systemPrefersDark: false,
  })
  assert.equal(badOverride.ok, false)
  assert.equal(badOverride.error.code, 'THEME_OVERRIDE')

  // unknown theme → typed resolution error
  const unknownTheme = resolveActiveTheme({
    themes: [themePkg],
    selection: { themeId: 'nope', paletteId: 'p', mode: 'light' },
    systemPrefersDark: false,
  })
  assert.equal(unknownTheme.ok, false)
  assert.ok(unknownTheme.error instanceof ThemeResolutionError)

  // themeToCss emits the palette-scoped system block (anti-FOUC)
  const css = themeToCss(themePkg)
  assert.ok(css.includes('[data-theme="smoke-theme"][data-palette="smoke-palette"]:not([data-mode])'))
  assert.ok(/@media\s*\(prefers-color-scheme:\s*dark\)/.test(css))
}

console.log(
  'SMOKE PASS: theme-engine validate(good+subAA) + validateContrastTokens override-persist + resolve/apply round-trip + override/unknown reject + themeToCss system block',
)

// ── @openprim/forms — define/validate (drop undeclared) + antispam + store round-trip via packaged dist ──
import { defineForm, validateSubmission } from '@openprim/forms'
import { checkAntiSpam, issueRenderToken } from '@openprim/forms/antispam'
import { createDbSubmissionStore, recordSubmission, formsSchema } from '@openprim/forms/store'

const smokeFormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'msg', type: 'textarea', label: 'Message', max: 500 },
  ],
  antispam: { honeypot: 'website', minFillMs: 2000 },
}

const smokeDefined = defineForm(smokeFormDef)
assert.equal(smokeDefined.ok, true)

// validation drops undeclared keys (never echoes raw input)
const smokeGood = validateSubmission(smokeFormDef, { email: 'a@b.co', msg: 'hi', evil: 'DROP TABLE' })
assert.equal(smokeGood.ok, true)
assert.equal(smokeGood.ok && 'evil' in smokeGood.value, false)

const smokeBad = validateSubmission(smokeFormDef, { email: 'nope' })
assert.equal(smokeBad.ok, false)

// anti-spam — honeypot + signed time-trap (age from the HMAC token, never a client renderedAt)
const smokeHoneypot = await checkAntiSpam(
  smokeFormDef,
  { website: 'bot' },
  { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0) },
)
assert.equal(smokeHoneypot.reason, 'honeypot')

const smokeTooFast = await checkAntiSpam(
  smokeFormDef,
  {},
  { now: 1500, secret: 's', renderToken: await issueRenderToken('s', 1000) },
)
assert.equal(smokeTooFast.reason, 'too-fast')

const smokeSlow = await checkAntiSpam(
  smokeFormDef,
  {},
  { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 1000) },
)
assert.equal(smokeSlow.ok, true)

// store round-trip over the packaged dist → db/dist → pglite (proves ./store composes the db contract)
const formsDb = createPgliteClient({ schema: formsSchema })
await formsDb.$client.exec(`
  CREATE TABLE form_submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    form_id text NOT NULL,
    data jsonb NOT NULL,
    meta jsonb,
    spam boolean NOT NULL DEFAULT false,
    created_at timestamptz(3) NOT NULL DEFAULT NOW()
  )
`)
const formsStore = createDbSubmissionStore(formsDb)

const smokeRecClean = await recordSubmission({
  form: smokeFormDef,
  raw: { email: 'a@b.co', msg: 'hi' },
  store: formsStore,
  antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0) },
})
assert.equal(smokeRecClean.ok, true)
assert.equal(smokeRecClean.ok && smokeRecClean.value.spam, false)

const smokeRecSpam = await recordSubmission({
  form: smokeFormDef,
  raw: { email: 'a@b.co', msg: 'hi', website: 'bot-filled' },
  store: formsStore,
  antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0) },
})
assert.equal(smokeRecSpam.ok, true)
assert.equal(smokeRecSpam.ok && smokeRecSpam.value.spam, true) // quarantined, NOT dropped

const smokeListClean = await formsStore.list('contact')
assert.equal(smokeListClean.items.length, 1) // spam excluded by default
const smokeListAll = await formsStore.list('contact', { includeSpam: true })
assert.equal(smokeListAll.items.length, 2) // data-loss floor: the spam submission IS stored

console.log('SMOKE PASS: forms define/validate drop-undeclared + honeypot/time-trap + store quarantine round-trip')


// @openprim/util W2 capability extensions — health aggregator, maintenance guard, error copy
import { aggregateHealth } from '@openprim/util/health'
import { maintenanceGuard } from '@openprim/util/maintenance'
import { errorCopy } from '@openprim/util'

const smokeHealth = await aggregateHealth([
  { name: 'db', check: async () => ({ name: 'db', status: 'ok' }) },
  {
    name: 'mail',
    check: async () => {
      throw new Error('connection refused')
    },
  },
])
assert.equal(smokeHealth.status, 'down') // a thrown probe => down; the aggregate never throws (availability floor)
assert.equal(smokeHealth.checks.find((c) => c.name === 'mail')?.status, 'down')

const smokeMaintBlocked = maintenanceGuard({ enabled: true }, ['user'])
assert.equal(smokeMaintBlocked.blocked, true)
assert.equal(smokeMaintBlocked.status, 503)
assert.equal(smokeMaintBlocked.headers?.['Retry-After'], '3600')
const smokeMaintAdmin = maintenanceGuard({ enabled: true, allowRoles: [] }, ['owner'])
assert.equal(smokeMaintAdmin.blocked, false) // HARD FLOOR: operator escape — never locked out even with allowRoles:[]

assert.equal(errorCopy(404).title, 'Page not found')
assert.equal(errorCopy(418).title, errorCopy(500).title) // unknown code falls back to 500 copy (always resolves)

console.log('SMOKE PASS: util health rollup(down) + maintenance block/admin-escape + errorCopy 500-fallback')


// @openprim/{db,cache} W2 Unit-2 — per-module healthCheck probes (db SELECT 1, cache set/get/del)
import { healthCheck as dbHealthCheck } from '@openprim/db/health'
import { healthCheck as cacheHealthCheck } from '@openprim/cache/health'

const smokePglite = createPgliteClient()
const smokeCacheBackend = createMemoryBackend()
const smokeProbes = await aggregateHealth([
  dbHealthCheck(smokePglite),
  cacheHealthCheck(smokeCacheBackend),
])
assert.equal(smokeProbes.status, 'ok') // both reachable
assert.equal(smokeProbes.checks.find((c) => c.name === 'db')?.status, 'ok')
assert.equal(smokeProbes.checks.find((c) => c.name === 'cache')?.status, 'ok')
assert.equal(await smokeCacheBackend.get('__health_probe__'), undefined) // probe key cleaned up

// info-disclosure floor: a failing db probe reports a GENERIC detail, never the raw driver error
const smokeDbDown = await dbHealthCheck({
  execute: async () => {
    throw new Error('postgres://user:hunter2@db.internal/prod')
  },
}).check()
assert.equal(smokeDbDown.status, 'down')
assert.equal(smokeDbDown.detail, 'query failed')
assert.ok(!String(smokeDbDown.detail).includes('hunter2'))

console.log('SMOKE PASS: db/cache healthCheck probes ok-rollup + probe-key cleanup + db down-path detail scrub')


// @openprim/content W2 capability extensions — settings KV, privacy consent, migrate backup/restore (admin-gated at the seam)
import { createDbSettingsStore, settingsTableSql, settingsSchema, SettingsValidationError } from '@openprim/content/settings'
import { parseConsent } from '@openprim/content/privacy'
import { exportContent, importContent, ContentMigrateError } from '@openprim/content/migrate'
import { contentRevisionsMigrationSql } from '@openprim/content/revisions'
import { contentTaxonomyMigrationSql } from '@openprim/content/taxonomy'
import { contentModelForwardMigrationSql, contentSchema } from '@openprim/content'

// ContentAuthzError identity via structural name guard (cross-package convention — never instanceof across dist boundaries)
const isAuthzError = (e) => e instanceof Error && e.name === 'ContentAuthzError'

// settings — typed KV round-trip + prototype-pollution key floor (security)
const contentSettingsDb = createPgliteClient({ schema: settingsSchema })
await contentSettingsDb.$client.exec(settingsTableSql())
const settingsStore = createDbSettingsStore(contentSettingsDb)
await settingsStore.set('site.name', 'Acme')
assert.equal(await settingsStore.get('site.name'), 'Acme')
let settingsRejected = false
try { await settingsStore.set('__proto__', 1) } catch (e) { settingsRejected = e instanceof SettingsValidationError }
assert.equal(settingsRejected, true) // prototype-pollution key rejected
assert.equal(({}).polluted, undefined)

// privacy — parseConsent forces categories.necessary:true even when the attacker blob sets it false (trust boundary)
const smokeConsent = parseConsent({ categories: { necessary: false, analytics: true }, recordedAt: '2026-06-19T00:00:00.000Z', version: '1' })
assert.ok(smokeConsent && smokeConsent.categories.necessary === true)
assert.equal(smokeConsent.categories.analytics, true) // non-necessary categories preserved as-set

// migrate — admin-gated full dump + restore round-trip over packaged dist → db/dist → pglite
const contentMigrateDb = createPgliteClient({ schema: contentSchema })
await contentMigrateDb.$client.exec(`
  CREATE TABLE content_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL, type text NOT NULL, title text NOT NULL,
    body text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'draft',
    visibility text NOT NULL DEFAULT 'public', published_at timestamptz(3),
    author text NOT NULL,
    category jsonb NOT NULL DEFAULT '[]'::jsonb, tag jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX content_entries_type_slug_uq ON content_entries (type, slug);
`)
for (const statement of contentModelForwardMigrationSql('postgres')) {
  await contentMigrateDb.$client.exec(statement)
}
// U2 revisions + U4 hierarchical taxonomy: exportContent calls termsForEntry (JOINs
// content_entry_terms→content_terms); the taxonomy migration ALTERs content_revisions, so revisions runs first.
await contentMigrateDb.$client.exec(contentRevisionsMigrationSql())
await contentMigrateDb.$client.exec(contentTaxonomyMigrationSql())
const contentAdmin = { id: 'admin-1', canEditAny: true, canPublish: true }
const contentSanitize = (raw) => raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')

// non-admin export is rejected fail-closed (info-disclosure floor) — zero rows read
let exportRejected = false
try { await exportContent(contentMigrateDb, { actor: { id: 'u', canEditAny: false } }) } catch (e) { exportRejected = isAuthzError(e) }
assert.equal(exportRejected, true)

// admin import → export round-trip; import requires BOTH canEditAny && canPublish
const smokeArchive = {
  version: 1,
  exportedAt: '2026-06-19T00:00:00.000Z',
  entries: [{
    id: '00000000-0000-4000-8000-000000000001', slug: 'hello', type: 'post', title: 'Hello',
    body: '<script>alert(1)</script>safe', status: 'published', visibility: 'public',
    publishedAt: new Date('2026-06-01T00:00:00.000Z'), author: 'orig-author',
    terms: [], createdAt: new Date(), updatedAt: new Date(),
  }],
}
const smokeImport = await importContent(contentMigrateDb, smokeArchive, { actor: contentAdmin, mode: 'merge', sanitize: contentSanitize })
assert.equal(smokeImport.imported, 1)
const smokeExport = await exportContent(contentMigrateDb, { actor: contentAdmin })
assert.equal(smokeExport.entries.length, 1)
assert.equal(smokeExport.entries[0].author, 'orig-author') // full-fidelity restore
assert.ok(!smokeExport.entries[0].body.includes('<script>')) // sanitized on restore (XSS floor)

// canEditAny WITHOUT canPublish cannot force-publish via restore (escalation floor)
let importEscalationRejected = false
try {
  await importContent(contentMigrateDb, smokeArchive, { actor: { id: 'u', canEditAny: true, canPublish: false }, mode: 'merge', sanitize: contentSanitize })
} catch (e) { importEscalationRejected = isAuthzError(e) }
assert.equal(importEscalationRejected, true)

// replace mode requires a TransactionalDatabase (data-loss floor) — a query-only handle is rejected before any wipe
let replaceGuardOk = false
try {
  await importContent(
    { select: () => contentMigrateDb.select(), insert: () => contentMigrateDb.insert(), delete: () => contentMigrateDb.delete(), execute: (q) => contentMigrateDb.execute(q) },
    smokeArchive, { actor: contentAdmin, mode: 'replace', sanitize: contentSanitize },
  )
} catch (e) { replaceGuardOk = e instanceof ContentMigrateError }
assert.equal(replaceGuardOk, true)

console.log('SMOKE PASS: content settings pollution-floor + privacy necessary:true + migrate admin-gated export/import round-trip + sanitize-on-restore + replace tx-guard')

// @openprim/commerce-catalog — pushSchema + multi-kind products + prices + visibility + immutability (packaged dist)
import {
  catalogSchema,
  getProductBySlug,
  isImmutableFieldError,
  isNoPriceForCurrencyError,
  product,
  pushSchema,
  resolvePrice,
  setVariantPrices,
  upsertProduct,
  variant,
  variantPrice,
} from '@openprim/commerce-catalog'

const catalogDb = createPgliteClient({ schema: catalogSchema })
await pushSchema(catalogDb)

const smokeMultiPrices = [
  { currency: 'USD', amount: 1999n, priceMode: 'exclusive' },
  { currency: 'EUR', amount: 1799n, priceMode: 'exclusive' },
]

async function smokeCatalogProduct(kind, slug, sku) {
  const created = await upsertProduct(catalogDb, { kind, slug, title: slug, status: 'active' })
  const [v] = await catalogDb.insert(variant).values({ productId: created.id, sku }).returning()
  await catalogDb.transaction(tx => setVariantPrices(tx, v.id, smokeMultiPrices))
  return getProductBySlug(catalogDb, slug, { audience: 'admin' })
}

const smokePhysical = await smokeCatalogProduct('physical', 'smoke-physical', 'PHY-1')
const smokeDigital = await smokeCatalogProduct('digital', 'smoke-digital', 'DIG-1')
const smokeVoucher = await smokeCatalogProduct('voucher', 'smoke-voucher', 'VCH-1')
assert.equal(smokePhysical?.kind, 'physical')
assert.equal(smokeDigital?.kind, 'digital')
assert.equal(smokeVoucher?.kind, 'voucher')
assert.equal(smokePhysical?.variants[0]?.prices.length, 2)

const smokeUsd = resolvePrice(smokePhysical.variants[0], 'USD')
assert.equal(smokeUsd.currency, 'USD')
assert.equal(smokeUsd.amount, 1999n)

let smokeNoJpy = false
try {
  resolvePrice(smokePhysical.variants[0], 'JPY')
} catch (e) {
  smokeNoJpy = isNoPriceForCurrencyError(e)
}
assert.equal(smokeNoJpy, true)

const smokeDraft = await upsertProduct(catalogDb, { kind: 'physical', slug: 'smoke-draft', title: 'Draft' })
assert.equal(await getProductBySlug(catalogDb, 'smoke-draft', { audience: 'public' }), null)
assert.ok(await getProductBySlug(catalogDb, 'smoke-draft', { audience: 'admin' }))

const smokeActive = await upsertProduct(catalogDb, {
  kind: 'physical',
  slug: 'smoke-active',
  title: 'Active',
  status: 'active',
})
assert.ok(await getProductBySlug(catalogDb, 'smoke-active', { audience: 'public' }))

const SMOKE_VENDOR_A = '11111111-1111-4111-8111-111111111111'
const SMOKE_VENDOR_B = '22222222-2222-4222-8222-222222222222'
const smokeImmutable = await upsertProduct(catalogDb, {
  kind: 'physical',
  slug: 'smoke-immutable',
  title: 'Immutable',
  vendorId: SMOKE_VENDOR_A,
})

let smokeKindImmutable = false
try {
  await upsertProduct(catalogDb, {
    id: smokeImmutable.id,
    kind: 'digital',
    slug: 'smoke-immutable',
    title: 'Immutable',
  })
} catch (e) {
  smokeKindImmutable = isImmutableFieldError(e) && e.field === 'kind'
}
assert.equal(smokeKindImmutable, true)

let smokeVendorImmutable = false
try {
  await upsertProduct(catalogDb, {
    id: smokeImmutable.id,
    kind: 'physical',
    slug: 'smoke-immutable',
    title: 'Immutable',
    vendorId: SMOKE_VENDOR_B,
  })
} catch (e) {
  smokeVendorImmutable = isImmutableFieldError(e) && e.field === 'vendorId'
}
assert.equal(smokeVendorImmutable, true)

const smokeResubmit = await upsertProduct(catalogDb, {
  id: smokeImmutable.id,
  kind: 'physical',
  slug: 'smoke-immutable',
  title: 'Immutable resubmit',
  vendorId: SMOKE_VENDOR_A,
})
assert.equal(smokeResubmit.title, 'Immutable resubmit')

console.log(
  'SMOKE PASS: commerce-catalog pushSchema + multi-kind prices + resolvePrice + visibility + kind/vendorId immutability',
)

// @openprim/commerce-cart — pure core + /testing memory store + /store-db pglite round-trip
import {
  applyToCart,
  isMixedCurrencyError,
} from '@openprim/commerce-cart'
import { createMemoryCartStore } from '@openprim/commerce-cart/testing'
import {
  cartSchema,
  createDbCartStore,
  pushSchema as pushCartSchema,
} from '@openprim/commerce-cart/store-db'

const SMOKE_VARIANT_A = '11111111-1111-4111-8111-111111111111'
const SMOKE_VARIANT_B = '22222222-2222-4222-8222-222222222222'

const cartSmokeDb = createPgliteClient({ schema: cartSchema })
await pushCartSchema(cartSmokeDb)
const cartSmokeStore = createDbCartStore(cartSmokeDb)
const smokeCartId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

let smokeCart = await applyToCart(cartSmokeStore, smokeCartId, {
  type: 'addLine',
  variantId: SMOKE_VARIANT_A,
  qty: 2,
  price: { amount: 1000n, currency: 'USD', priceMode: 'inclusive' },
})
smokeCart = await applyToCart(cartSmokeStore, smokeCartId, {
  type: 'addLine',
  variantId: SMOKE_VARIANT_B,
  qty: 1,
  price: { amount: 500n, currency: 'USD', priceMode: 'inclusive' },
})
assert.equal(typeof smokeCart.subtotal, 'bigint')
assert.equal(smokeCart.subtotal, 2500n)

let smokeMixedCurrency = false
try {
  await applyToCart(cartSmokeStore, smokeCartId, {
    type: 'addLine',
    variantId: SMOKE_VARIANT_B,
    qty: 1,
    price: { amount: 500n, currency: 'EUR', priceMode: 'inclusive' },
  })
} catch (e) {
  smokeMixedCurrency = isMixedCurrencyError(e)
}
assert.equal(smokeMixedCurrency, true)

const smokeMemStore = createMemoryCartStore()
await smokeMemStore.save({
  id: 'smoke-guest-cart',
  currency: 'USD',
  lines: [
    {
      lineId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      variantId: SMOKE_VARIANT_A,
      qty: 2,
      price: { amount: 1000n, currency: 'USD', priceMode: 'inclusive' },
      vendorId: null,
    },
  ],
  subtotal: 2000n,
})
await smokeMemStore.save({
  id: 'smoke-user-cart',
  currency: 'USD',
  lines: [
    {
      lineId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      variantId: SMOKE_VARIANT_A,
      qty: 1,
      price: { amount: 1200n, currency: 'USD', priceMode: 'inclusive' },
      vendorId: null,
    },
  ],
  subtotal: 1200n,
})
const smokeMerged = await smokeMemStore.merge('smoke-guest-cart', 'smoke-user-cart')
assert.equal(smokeMerged.lines[0]?.qty, 3)
assert.equal(smokeMerged.subtotal, 3600n)

console.log(
  'SMOKE PASS: commerce-cart applyToCart bigint subtotal + MixedCurrencyError + memory merge + store-db round-trip',
)

// @openprim/commerce-inventory — pushSchema + reserve + getAvailability + consume + unlimited (packaged dist)
import {
  consume as inventoryConsume,
  getAvailability,
  inventorySchema,
  isOversoldError,
  pushSchema as pushInventorySchema,
  reserve as inventoryReserve,
  setInventory,
} from '@openprim/commerce-inventory'

const INVENTORY_SKU = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const inventoryDb = createPgliteClient({ schema: inventorySchema })
await pushInventorySchema(inventoryDb)
await inventoryDb.transaction((tx) => setInventory(tx, { skuId: INVENTORY_SKU, quantityTotal: 3 }))

const smokeNow = new Date()
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { skuId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-1', now: smokeNow }),
)
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { skuId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-2', now: smokeNow }),
)

let smokeInventoryOversold = false
try {
  await inventoryDb.transaction((tx) =>
    inventoryReserve(tx, { skuId: INVENTORY_SKU, qty: 2, holderRef: 'smoke-3', now: smokeNow }),
  )
} catch (e) {
  smokeInventoryOversold = isOversoldError(e)
}
assert.equal(smokeInventoryOversold, true)
assert.equal(await getAvailability(inventoryDb, INVENTORY_SKU), 1)

const smokeReservation = await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { skuId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-consume', now: smokeNow }),
)
assert.equal(await getAvailability(inventoryDb, INVENTORY_SKU), 0)

const smokeConsumedOnce = await inventoryDb.transaction((tx) =>
  inventoryConsume(tx, smokeReservation.reservationId),
)
const smokeConsumedTwice = await inventoryDb.transaction((tx) =>
  inventoryConsume(tx, smokeReservation.reservationId),
)
assert.equal(smokeConsumedOnce, true)
assert.equal(smokeConsumedTwice, false)

const UNLIMITED_SKU = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
await inventoryDb.transaction((tx) => setInventory(tx, { skuId: UNLIMITED_SKU, quantityTotal: null }))
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { skuId: UNLIMITED_SKU, qty: 999, holderRef: 'smoke-unlimited', now: smokeNow }),
)
assert.equal(await getAvailability(inventoryDb, UNLIMITED_SKU), null)

console.log(
  'SMOKE PASS: commerce-inventory reserve oversell guard + getAvailability + consume boolean + unlimited stock',
)

// @openprim/commerce-orders — pushSchema + createOrder + integrity + charge lifecycle + recordStep + executeRefund
import {
  assertOrderIntegrity,
  claimForCharge,
  createOrder,
  getOrderById,
  isOrderIntegrityError,
  isRefundExceedsPaidError,
  markPaid,
  order,
  ordersSchema,
  pushSchema as pushOrdersSchema,
  recordStep,
} from '@openprim/commerce-orders'
import { executeRefund as executeOrderRefund } from '@openprim/commerce-orders/returns'

const ORDERS_VARIANT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const ORDERS_BUYER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const ORDERS_CHARGE = 'ch_smoke_orders'
const ordersDb = createPgliteClient({ schema: ordersSchema })
await pushOrdersSchema(ordersDb)

const smokeOrderInput = {
  idempotencyKey: 'smoke-orders-idem-1',
  buyerRef: { userId: ORDERS_BUYER },
  currency: 'USD',
  priceMode: 'exclusive',
  subtotal: 100n,
  tax: 0n,
  discount: 0n,
  total: 100n,
  lines: [
    {
      variantId: ORDERS_VARIANT,
      kind: 'physical',
      qty: 1,
      unitPrice: 100n,
      lineTotal: 100n,
      currency: 'USD',
      vendorId: null,
    },
  ],
  splits: [{ vendorId: null, amount: 100n, funder: 'platform' }],
}

let smokeIntegrityRejected = false
try {
  assertOrderIntegrity({
    ...smokeOrderInput,
    splits: [{ vendorId: null, amount: 50n, funder: 'platform' }],
  })
} catch (e) {
  smokeIntegrityRejected = isOrderIntegrityError(e)
}
assert.equal(smokeIntegrityRejected, true)

const smokeCreated = await ordersDb.transaction((tx) => createOrder(tx, smokeOrderInput))
await ordersDb.transaction((tx) => claimForCharge(tx, smokeCreated.id))
await ordersDb.transaction((tx) => markPaid(tx, smokeCreated.id, ORDERS_CHARGE))

const smokePaid = await getOrderById(ordersDb, smokeCreated.id, { userId: ORDERS_BUYER })
assert.equal(smokePaid?.status, 'paid')

const smokeStepFirst = await ordersDb.transaction((tx) =>
  recordStep(tx, smokeCreated.id, 'smoke-step', { ok: true }),
)
const smokeStepSecond = await ordersDb.transaction((tx) =>
  recordStep(tx, smokeCreated.id, 'smoke-step', { ok: true }),
)
assert.equal(smokeStepFirst, true)
assert.equal(smokeStepSecond, false)

const smokeLineId = smokeCreated.lines[0].id
const smokeRefundPort = async (req) => ({
  kind: 'refunded',
  refundKey: req.refundKey,
  chargeKey: req.chargeKey,
  providerRef: 're_smoke',
  amount: req.amount,
})

await executeOrderRefund(
  ordersDb,
  smokeCreated.id,
  [{ orderLineId: smokeLineId, qty: 1, amount: 60n }],
  smokeRefundPort,
  { isAdmin: true },
)

const smokePartial = await getOrderById(ordersDb, smokeCreated.id, { isAdmin: true })
assert.equal(smokePartial?.status, 'partially_refunded')

let smokeOverRefund = false
try {
  await executeOrderRefund(
    ordersDb,
    smokeCreated.id,
    [{ orderLineId: smokeLineId, qty: 1, amount: 60n }],
    smokeRefundPort,
    { isAdmin: true },
  )
} catch (e) {
  smokeOverRefund = isRefundExceedsPaidError(e)
}
assert.equal(smokeOverRefund, true)

console.log(
  'SMOKE PASS: commerce-orders createOrder + integrity + claimForCharge + markPaid + recordStep + executeRefund + over-refund guard',
)

// @openprim/commerce-promotions — pushSchema + getPromoByCode + validatePromo + applyPromo + recordRedemption
import {
  applyPromo,
  getPromoByCode,
  promo,
  promotionsSchema,
  pushSchema as pushPromotionsSchema,
  recordRedemption,
  validatePromo,
} from '@openprim/commerce-promotions'

const PROMO_SMOKE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const PROMO_SMOKE_USER = 'user-smoke-promotions'
const promotionsDb = createPgliteClient({ schema: promotionsSchema })
await pushPromotionsSchema(promotionsDb)

await promotionsDb.insert(promo).values({
  id: PROMO_SMOKE_ID,
  code: 'SMOKE10',
  kind: 'percentage',
  valueBps: 1000,
  scope: { kind: 'all' },
  eligibility: {},
  funder: 'platform',
  vendorId: null,
  active: true,
})

const smokePromo = await getPromoByCode(promotionsDb, 'SMOKE10')
assert.ok(smokePromo)

const smokeValidation = validatePromo(smokePromo, {
  now: new Date(),
  userId: PROMO_SMOKE_USER,
  cartSubtotal: 1000n,
  cartCurrency: 'USD',
  lines: [{ lineId: 'line-1', unitPrice: 1000n, qty: 1, vendorId: null }],
})
assert.equal(smokeValidation.ok, true)

const smokeDiscount = applyPromo(smokePromo, {
  currency: 'USD',
  lines: [{ lineId: 'line-1', unitPrice: 1000n, qty: 1, vendorId: null }],
})
const smokeDiscountSum = smokeDiscount.perLine.reduce((acc, entry) => acc + entry.amount, 0n)
assert.equal(smokeDiscountSum, smokeDiscount.total)

await promotionsDb.transaction((tx) => recordRedemption(tx, PROMO_SMOKE_ID, PROMO_SMOKE_USER))

console.log(
  'SMOKE PASS: commerce-promotions getPromoByCode + validatePromo + applyPromo Σ==total + recordRedemption',
)

// @openprim/commerce-fulfillment — pushSchema (orders + fulfillment) + digital grant + voucher issue + createShipment
import {
  createShipment,
  fulfillmentDbSchema,
  grantDigitalAccess,
  issueVoucher,
  ownerKeyOf,
  pushSchema as pushFulfillmentSchema,
} from '@openprim/commerce-fulfillment'
import { grantDigitalAccess as digitalGrant } from '@openprim/commerce-fulfillment/digital'
import { issueVoucher as voucherIssue } from '@openprim/commerce-fulfillment/voucher'
import { createShipment as physicalCreateShipment } from '@openprim/commerce-fulfillment/physical'
import { createMemoryStorageAdapter } from '@openprim/commerce-fulfillment/testing'

const FULFILLMENT_ORDER_ID = '99999999-9999-4999-8999-999999999999'
const FULFILLMENT_BUYER = '88888888-8888-4888-8888-888888888888'
const fulfillmentDb = createPgliteClient({ schema: fulfillmentDbSchema })
await pushOrdersSchema(fulfillmentDb)
await pushFulfillmentSchema(fulfillmentDb)

const smokeGrant = await fulfillmentDb.transaction((tx) =>
  grantDigitalAccess(tx, {
    orderId: FULFILLMENT_ORDER_ID,
    itemId: 'variant-digital-smoke',
    ownerKey: ownerKeyOf({ userId: FULFILLMENT_BUYER }),
    blobKey: 'blob/digital/smoke.zip',
  }),
)
assert.ok(smokeGrant.id)

const smokeVouchers = await fulfillmentDb.transaction((tx) =>
  issueVoucher(tx, {
    orderId: FULFILLMENT_ORDER_ID,
    lineId: 'line-voucher-smoke',
    qty: 2,
    vendorId: 'vendor-smoke',
    expiresAt: null,
  }),
)
assert.equal(smokeVouchers.length, 2)

const smokeShipment = await fulfillmentDb.transaction((tx) =>
  createShipment(tx, {
    orderId: FULFILLMENT_ORDER_ID,
    lineIds: ['line-physical-smoke'],
    address: {
      line1: '1 Smoke St',
      city: 'Harness',
      postalCode: '12345',
      country: 'US',
    },
  }),
)
assert.equal(smokeShipment.status, 'pending')

assert.equal(typeof digitalGrant, 'function')
assert.equal(typeof voucherIssue, 'function')
assert.equal(typeof physicalCreateShipment, 'function')
assert.equal(typeof createMemoryStorageAdapter, 'function')

console.log(
  'SMOKE PASS: commerce-fulfillment orders+fulfillment pushSchema + digital grant + voucher issue + createShipment + subpaths',
)

// @openprim/commerce-reviews — pushReviewsSchema + submit + aggregate + moderate + reply + list
import {
  getRatingAggregate,
  listReviews,
  moderateReview,
  pushReviewsSchema,
  replyToReview,
  reviewsSchema,
  submitReview,
} from '@openprim/commerce-reviews'
import {
  createFakeVerifiedPurchasePort,
  noOpAutoApproveModerationAdapter,
} from '@openprim/commerce-reviews/testing'

const REVIEWS_PRODUCT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const REVIEWS_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const REVIEWS_PURCHASE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const REVIEWS_VENDOR_ID = 'vendor-smoke'

const reviewsDb = createPgliteClient({ schema: reviewsSchema })
await pushReviewsSchema(reviewsDb)

const reviewsPurchaserPort = createFakeVerifiedPurchasePort({ purchased: true })

const submittedReview = await submitReview(
  reviewsDb,
  {
    productId: REVIEWS_PRODUCT_ID,
    userId: REVIEWS_USER_ID,
    purchaseId: REVIEWS_PURCHASE_ID,
    vendorId: REVIEWS_VENDOR_ID,
    rating: 5,
    body: 'smoke review',
  },
  {
    verifiedPurchase: reviewsPurchaserPort,
    moderation: noOpAutoApproveModerationAdapter,
  },
)
assert.equal(submittedReview.status, 'approved')

const aggregate = await getRatingAggregate(reviewsDb, REVIEWS_PRODUCT_ID)
assert.equal(aggregate.count, 1)
assert.equal(aggregate.avg, 5)
assert.equal(aggregate.distribution[5], 1)

await moderateReview(reviewsDb, submittedReview.id, 'approve')

await replyToReview(reviewsDb, submittedReview.id, REVIEWS_VENDOR_ID, 'thanks for the review')

const publicPage = await listReviews(reviewsDb, REVIEWS_PRODUCT_ID, { audience: 'public' })
assert.equal(publicPage.items.length, 1)
assert.equal(publicPage.items[0]?.vendorReply, 'thanks for the review')

console.log(
  'SMOKE PASS: commerce-reviews pushReviewsSchema + submitReview + getRatingAggregate + moderateReview + replyToReview + listReviews',
)

// ── @openprim/commerce-checkout — full digital spine: startCheckout → ingestWebhook → makeSettlementDispatch ──
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import {
  checkoutDbSchema,
  pushSchema as pushCheckoutSchema,
  startCheckout,
} from '@openprim/commerce-checkout'
import { makeSettlementDispatch } from '@openprim/commerce-checkout/webhook'
import {
  createFakeIntentStore,
  createFakePaymentProvider,
  createPgDedupStore,
  fakeFulfillmentPorts,
} from '@openprim/commerce-checkout/testing'

const checkoutExecFile = promisify(execFile)
const checkoutRequire = createRequire(import.meta.url)

function checkoutEmbeddedPlatformPackage() {
  const { platform, arch } = process
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64'
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64'
  throw new Error(`unsupported embedded-postgres platform: ${platform}-${arch}`)
}

function checkoutResolveBinDir() {
  const pkg = `@embedded-postgres/${checkoutEmbeddedPlatformPackage()}`
  const entry = checkoutRequire.resolve(pkg)
  return join(dirname(entry), '..', 'native', 'bin')
}

async function checkoutEphemeralPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        server.close()
        reject(new Error('failed to allocate ephemeral port'))
        return
      }
      const port = addr.port
      server.close((err) => (err ? reject(err) : resolve(port)))
    })
    server.on('error', reject)
  })
}

async function checkoutWaitForPostgres(pool, attempts = 60, delayMs = 250) {
  let lastErr
  for (let i = 0; i < attempts; i++) {
    try {
      await pool.query('SELECT 1')
      return
    } catch (e) {
      lastErr = e
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

async function checkoutStartPg() {
  const binDir = checkoutResolveBinDir()
  const ext = process.platform === 'win32' ? '.exe' : ''
  const initdbBin = join(binDir, `initdb${ext}`)
  const postgresBin = join(binDir, `postgres${ext}`)
  const dataDir = await mkdtemp(join(tmpdir(), 'smoke-commerce-checkout-pg-'))
  const port = await checkoutEphemeralPort()
  const user = 'test'
  const pgEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' }

  let proc, pool, closePool
  const stop = async () => {
    const results = await Promise.allSettled(closePool ? [closePool()] : [])
    await stopPostgres(proc)
    await rm(dataDir, { recursive: true, force: true })
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  }
  try {
    const initialization = postgresCommand(initdbBin, ['-D', dataDir, '-U', user, '-A', 'trust', '--no-sync'], pgEnv)
    await checkoutExecFile(initialization.file, initialization.args, { env: pgEnv })
    await new Promise((resolve, reject) => {
      const command = postgresCommand(postgresBin,
        ['-D', dataDir, '-p', String(port), '-k', dataDir, '-c', 'listen_addresses=127.0.0.1'], pgEnv)
      proc = spawn(command.file, command.args, { stdio: 'ignore', env: pgEnv })
      proc.on('error', reject)
      proc.once('spawn', () => resolve())
    })
    pool = new pg.Pool({ host: '127.0.0.1', port, user, database: 'postgres' })
    closePool = trackPostgresPool(pool)
    await checkoutWaitForPostgres(pool)
    const db = drizzle(pool, { schema: checkoutDbSchema })
    await pushOrdersSchema(db)
    await pushCheckoutSchema(db)
    await pushFulfillmentSchema(db)
    await pushSchema(db)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id text PRIMARY KEY,
        claimed_at timestamptz,
        claim_token text,
        processed_at timestamptz
      )
    `)
    return { db, pool, stop }
  } catch (error) { await stop(); throw error }
}

{
  const CHECKOUT_VARIANT = '22222222-2222-4222-8222-222222222222'
  const CHECKOUT_BUYER = '33333333-3333-4333-8333-333333333333'
  const { db, pool, stop } = await checkoutStartPg()
  try {
    const productId = crypto.randomUUID()
    await db.insert(product).values({
      id: productId,
      kind: 'digital',
      slug: 'smoke-digital',
      title: 'Smoke Digital',
      status: 'active',
      media: [],
      tags: [],
    })
    await db.insert(variant).values({
      id: CHECKOUT_VARIANT,
      productId,
      sku: 'smoke-digital-sku',
      attributes: {},
    })
    await db.insert(variantPrice).values({
      variantId: CHECKOUT_VARIANT,
      currency: 'USD',
      amount: 1000n,
      priceMode: 'exclusive',
    })

    const ledgerKeys = new Set()
    const checkoutLedger = {
      async appendEntry(_db, input) {
        if (ledgerKeys.has(input.key)) return { inserted: false, id: null }
        ledgerKeys.add(input.key)
        return { inserted: true, id: `le-${input.key}` }
      },
    }
    const provider = createFakePaymentProvider({
      kind: 'requires_client_action',
      clientSecret: 'sec_smoke_checkout',
      providerRef: 'pi_smoke_checkout',
    })
    const fulfillment = fakeFulfillmentPorts({ db })
    const checkoutDeps = {
      db,
      provider,
      ledger: checkoutLedger,
      intentStore: createFakeIntentStore(),
      fulfillment,
    }

    const cart = {
      id: 'smoke-cart',
      currency: 'USD',
      subtotal: 1000n,
      lines: [
        {
          lineId: 'line-smoke-1',
          variantId: CHECKOUT_VARIANT,
          qty: 1,
          price: { amount: 1000n, currency: 'USD', priceMode: 'exclusive' },
          vendorId: null,
        },
      ],
    }

    const started = await startCheckout(checkoutDeps, {
      cart,
      buyerRef: { userId: CHECKOUT_BUYER },
      priceMode: 'exclusive',
      currency: 'USD',
      buyerCountry: 'DE',
      idempotencyKey: crypto.randomUUID(),
    })
    assert.equal(started.clientSecret, 'sec_smoke_checkout')

    const dedup = createPgDedupStore(pool)
    const dispatch = makeSettlementDispatch(checkoutDeps)
    const eventId = 'smoke-checkout-settlement-1'
    const [startedOrderRow] = await db.select().from(order).where(eq(order.id, started.orderId))
    const settlementEvent = {
      eventId,
      kind: 'settlement',
      chargeKey: `charge:${encodeURIComponent(started.orderId)}`,
      providerRef: 'pi_smoke_settled',
      amount: Number(startedOrderRow.total),
    }
    const webhookProvider = {
      provider: 'fake',
      emitsInvoiceOnCharge: false,
      charge: async () => {
        throw new Error('not used in webhook path')
      },
      refund: async () => ({ kind: 'pending' }),
      parseWebhook: async () => settlementEvent,
    }

    const firstWebhook = await ingestWebhook(
      new Request('https://smoke/checkout-webhook', { method: 'POST', body: '{}' }),
      {
        provider: webhookProvider,
        dedupStore: dedup,
        dispatch,
        ledger: checkoutLedger,
        db,
      },
    )
    assert.equal(firstWebhook.status, 200)

    const [paidRow] = await db.select().from(order).where(eq(order.id, started.orderId))
    assert.equal(paidRow?.status, 'paid')

    const grantCount = async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*)::int AS count FROM access_grant WHERE order_id = ${started.orderId}::uuid
      `)
      const rows = res.rows ?? res
      return Number(rows[0]?.count ?? 0)
    }
    assert.equal(await grantCount(), 1)

    const redelivery = await ingestWebhook(
      new Request('https://smoke/checkout-webhook', { method: 'POST', body: '{}' }),
      {
        provider: webhookProvider,
        dedupStore: dedup,
        dispatch,
        ledger: checkoutLedger,
        db,
      },
    )
    assert.equal(redelivery.status, 200)
    assert.equal(await grantCount(), 1)
    assert.equal(dedup.marked.filter((id) => id === eventId).length, 1)
  } finally {
    await stop()
  }
}

console.log(
  'SMOKE PASS: @openprim/commerce-checkout digital spine startCheckout→ingestWebhook→makeSettlementDispatch exactly-once',
)

// @openprim/commerce-marketplace — multi-vendor spine over pglite + single-seller additive proof
import {
  applyAsVendor,
  approveVendor,
  assertVendorCanSell,
  computeVendorSplits,
  createVendorProduct,
  getVendorOrders,
  isVendorProductNotFoundError,
  isVendorStateError,
  marketplaceDbSchema,
  pushSchema as pushMarketplaceSchema,
  resolveCommissionRate,
  setVendorCommissionRate,
  suspendVendor,
  updateVendorProduct,
} from '@openprim/commerce-marketplace'
import { pushSchema as pushCatalogSchema } from '@openprim/commerce-catalog'

const MP_USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MP_USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MP_BUYER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const MP_VARIANT_A = '11111111-1111-4111-8111-111111111111'
const MP_VARIANT_B = '22222222-2222-4222-8222-222222222222'
const MP_ADMIN = { isAdmin: true }

const mpDb = createPgliteClient({ schema: marketplaceDbSchema })
await pushMarketplaceSchema(mpDb)
await pushCatalogSchema(mpDb)
await pushOrdersSchema(mpDb)

const mpVendorA = await mpDb.transaction((tx) =>
  applyAsVendor(tx, { ownerUserId: MP_USER_A, name: 'Smoke Shop A' }),
)
const mpVendorB = await mpDb.transaction((tx) =>
  applyAsVendor(tx, { ownerUserId: MP_USER_B, name: 'Smoke Shop B' }),
)
await mpDb.transaction((tx) => approveVendor(tx, mpVendorA.id, MP_ADMIN))
await mpDb.transaction((tx) => approveVendor(tx, mpVendorB.id, MP_ADMIN))

const mpProductA = await mpDb.transaction((tx) =>
  createVendorProduct(tx, { userId: MP_USER_A }, {
    kind: 'physical',
    slug: 'smoke-mp-a',
    title: 'Smoke Product A',
    vendorId: mpVendorB.id,
  }),
)
const mpProductB = await mpDb.transaction((tx) =>
  createVendorProduct(tx, { userId: MP_USER_B }, {
    kind: 'physical',
    slug: 'smoke-mp-b',
    title: 'Smoke Product B',
    vendorId: mpVendorA.id,
  }),
)
assert.equal(mpProductA.vendorId, mpVendorA.id)
assert.equal(mpProductB.vendorId, mpVendorB.id)

let mpIdorBlocked = false
try {
  await mpDb.transaction((tx) =>
    updateVendorProduct(tx, { userId: MP_USER_B }, mpProductA.id, { title: 'Stolen' }),
  )
} catch (e) {
  mpIdorBlocked = isVendorProductNotFoundError(e)
}
assert.equal(mpIdorBlocked, true)

await mpDb.transaction((tx) =>
  createOrder(tx, {
    idempotencyKey: 'smoke-mp-order-a',
    buyerRef: { userId: MP_BUYER },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 1000n,
    tax: 100n,
    discount: 0n,
    total: 1100n,
    lines: [
      {
        variantId: MP_VARIANT_A,
        kind: 'physical',
        qty: 1,
        unitPrice: 1000n,
        lineTotal: 1000n,
        currency: 'USD',
        vendorId: mpVendorA.id,
      },
    ],
    splits: [{ vendorId: mpVendorA.id, amount: 1100n, funder: 'vendor' }],
  }),
)
await mpDb.transaction((tx) =>
  createOrder(tx, {
    idempotencyKey: 'smoke-mp-order-b',
    buyerRef: { userId: MP_BUYER },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 2000n,
    tax: 200n,
    discount: 0n,
    total: 2200n,
    lines: [
      {
        variantId: MP_VARIANT_B,
        kind: 'physical',
        qty: 1,
        unitPrice: 2000n,
        lineTotal: 2000n,
        currency: 'USD',
        vendorId: mpVendorB.id,
      },
    ],
    splits: [{ vendorId: mpVendorB.id, amount: 2200n, funder: 'vendor' }],
  }),
)

const mpOrdersA = await getVendorOrders(mpDb, { userId: MP_USER_A, vendorId: mpVendorB.id })
assert.equal(mpOrdersA.items.length, 1)
assert.equal(mpOrdersA.items[0]?.lines[0]?.vendorId, mpVendorA.id)
assert.ok(
  mpOrdersA.items.every((o) => o.lines.every((line) => line.vendorId === mpVendorA.id)),
)

await mpDb.transaction((tx) => setVendorCommissionRate(tx, mpVendorA.id, MP_ADMIN, 1500))

const mpSubtotal = 3000n
const mpTax = 300n
const mpDiscount = 0n
const mpTotal = mpSubtotal + mpTax - mpDiscount
const mpLines = [
  {
    variantId: MP_VARIANT_A,
    kind: 'physical',
    qty: 1,
    unitPrice: 1000n,
    lineTotal: 1000n,
    currency: 'USD',
    vendorId: mpVendorA.id,
  },
  {
    variantId: MP_VARIANT_B,
    kind: 'physical',
    qty: 1,
    unitPrice: 2000n,
    lineTotal: 2000n,
    currency: 'USD',
    vendorId: mpVendorB.id,
  },
]
const mpRateA = await resolveCommissionRate(mpDb, mpVendorA.id)
const mpRateB = await resolveCommissionRate(mpDb, mpVendorB.id)
const mpSplits = computeVendorSplits({
  lines: mpLines.map((line) => ({ vendorId: line.vendorId, lineTotal: line.lineTotal })),
  subtotal: mpSubtotal,
  total: mpTotal,
  rates: new Map([
    [mpVendorA.id, mpRateA],
    [mpVendorB.id, mpRateB],
  ]),
})
assertOrderIntegrity({
  subtotal: mpSubtotal,
  tax: mpTax,
  discount: mpDiscount,
  total: mpTotal,
  lines: mpLines,
  splits: mpSplits,
})

await mpDb.transaction((tx) => suspendVendor(tx, mpVendorB.id, MP_ADMIN))

let mpSuspendedBlocked = false
try {
  await assertVendorCanSell(mpDb, mpVendorB.id)
} catch (e) {
  mpSuspendedBlocked = isVendorStateError(e)
}
assert.equal(mpSuspendedBlocked, true)

const mpOrdersOnlyDb = createPgliteClient({ schema: ordersSchema })
await pushOrdersSchema(mpOrdersOnlyDb)
const mpSingleSeller = await mpOrdersOnlyDb.transaction((tx) =>
  createOrder(tx, {
    idempotencyKey: 'smoke-mp-single-seller',
    buyerRef: { userId: MP_BUYER },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 500n,
    tax: 0n,
    discount: 0n,
    total: 500n,
    lines: [
      {
        variantId: MP_VARIANT_A,
        kind: 'physical',
        qty: 1,
        unitPrice: 500n,
        lineTotal: 500n,
        currency: 'USD',
        vendorId: null,
      },
    ],
    splits: [{ vendorId: null, amount: 500n, funder: 'platform' }],
  }),
)
assert.equal(mpSingleSeller.lines[0]?.vendorId, null)
assert.equal(mpSingleSeller.splits[0]?.vendorId, null)

console.log(
  'SMOKE PASS: commerce-marketplace multi-vendor spine IDOR guard + splits integrity + single-seller additive',
)

// @openprim/fields — headless core define/validate + migration SQL (packaged dist)
import {
  defineFieldGroup as defineFieldsGroup,
  validateValues as validateFieldValues,
  fieldsMigrationSql,
} from '@openprim/fields'

const fieldsSmokeGroup = defineFieldsGroup({
  key: 'attrs',
  label: 'Attrs',
  location: { entityType: 'product' },
  fields: [{ type: 'text', key: 'material', label: 'Material' }],
})
assert.equal(fieldsSmokeGroup.origin, 'code')
validateFieldValues(fieldsSmokeGroup, { material: 'leather' })
assert.ok(fieldsMigrationSql().length > 0)
console.log(
  'SMOKE PASS: fields defineFieldGroup + validateValues + fieldsMigrationSql non-empty via package import',
)

// @openprim/i18n-content — headless EAV content store smoke
import {
  i18nContentMigrationSql,
  setTranslation,
  getTranslations,
} from '@openprim/i18n-content'

assert.ok(typeof i18nContentMigrationSql === 'string' && i18nContentMigrationSql.length > 0)
assert.equal(typeof setTranslation, 'function')
assert.equal(typeof getTranslations, 'function')
console.log('SMOKE PASS: i18n-content i18nContentMigrationSql (string, non-empty) + setTranslation + getTranslations exported via package import')

// @openprim/i18n-translator — core barrel + ./worker sweep subpath smoke
import { hashSource } from '@openprim/i18n-translator'
import { createTranslationWorker } from '@openprim/i18n-translator/worker'

const hash = await hashSource('hello')
assert.ok(typeof hash === 'string' && hash.length > 0)
assert.equal(typeof createTranslationWorker, 'function')
console.log('SMOKE PASS: i18n-translator hashSource + worker createTranslationWorker exported via package import')

// The preceding in-process fixtures are complete. Drain every owned PGlite
// runtime through its public teardown API before starting independent native proofs.
// Async callbacks capture synchronous and asynchronous close failures alike;
// all clients settle before a failure is propagated. This is not a memory-release
// or historical Xvfb-causality assertion.
const completedPgliteClosures = await Promise.allSettled([
  db,
  authDb,
  tenancyClient,
  ledgerDb,
  inboxDb,
  formsDb,
  smokePglite,
  contentSettingsDb,
  contentMigrateDb,
  catalogDb,
  cartSmokeDb,
  inventoryDb,
  ordersDb,
  promotionsDb,
  fulfillmentDb,
  reviewsDb,
  mpDb,
  mpOrdersOnlyDb,
].map(async client => {
  await client.$client.close()
}))
for (const result of completedPgliteClosures) {
  if (result.status === 'rejected') throw result.reason
}

// Independent public-entrypoint proof for the optional seller listing capabilities.
await import('./marketplace-listing-smoke.mjs')

await import('./ledger-accounts-smoke.mjs')

await import('../packages/affiliate/tools/payout-accounts-smoke.mjs')

// Independent physical delivery/pickup proof through published entrypoints and real PostgreSQL locks.
await import('../packages/commerce-fulfillment/tools/manual-smoke.mjs')
await import('../packages/affiliate/tools/programs-smoke.mjs')

await import('../packages/commerce-promotions/tools/promotion-lifecycle-smoke.mjs')

await import('../packages/affiliate/tools/conversions-smoke.mjs')

await import('../packages/affiliate/tools/signup-screening-smoke.mjs')

await import('../packages/affiliate/tools/welcome-smoke.mjs')


await import('../packages/affiliate/tools/signup-conversions-smoke.mjs')

await import('../packages/commerce-inventory/tools/commitments-smoke.mjs')

await import('./order-pricing-smoke.mjs')

await import('../packages/commerce-orders/tools/order-finance-smoke.mjs')

await import('../packages/commerce-checkout/tools/purchase-smoke.mjs')

await import('../packages/commerce-marketplace/tools/seller-profiles-smoke.mjs')

await import('../packages/commerce-marketplace/tools/seller-financial-smoke.mjs')
await import('../packages/invoicing/tools/issuers-smoke.mjs')

await import('../packages/invoicing/tools/documents-smoke.mjs')

await import('../packages/commerce-checkout-react/tools/purchase-smoke.mjs')
await import('../packages/commerce-marketplace/tools/documents-smoke.mjs')

await import('../packages/commerce-orders/tools/contract-smoke.mjs')

await import('../packages/commerce-marketplace-react/tools/settlement-smoke.mjs')

await import('../packages/affiliate-react/tools/programs-smoke.mjs')

await import('../packages/commerce-cart/tools/ownership-smoke.mjs')

await import('../packages/commerce-marketplace/tools/public-catalog-smoke.mjs')

await import('../packages/commerce-cart-react/tools/ownership-smoke.mjs')

await import('../packages/jobs/tools/leases-smoke.mjs')

await import('../packages/commerce-cart/tools/adoption-smoke.mjs')

await import('../packages/auth/tools/user-reactivation-smoke.mjs')

await import('../packages/billing/tools/stripe-refund-recovery-smoke.mjs')
await import('../packages/billing/tools/stripe-charge-read-smoke.mjs')
await import('../packages/billing/tools/paypal-webhook-smoke.mjs')

await import('../packages/uploads/tools/storage-postgres-smoke.mjs')

await import('../packages/mail/tools/resend-smoke.mjs')
