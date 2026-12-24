import { postgresCommand, stopPostgres, trackPostgresPool } from '../tooling/pg-template/index.js'
import { createI18n, t } from '@openprim/i18n'
import { dir } from '@openprim/i18n/rtl'
import { formatCurrency } from '@openprim/i18n/format'
import { plural } from '@openprim/i18n/plural'
import { createSecretBox, isSecretBoxError, sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken, verifyToken } from '@openprim/util/tokens'
import { hashPassword, verifyPassword } from '@openprim/auth/engine-custom'
import { pglite } from '@openprim/db/pglite'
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
const secretBox = createSecretBox({ current: 'v1', keys: { v1: utilKeyB64 } })
const cipher = await secretBox.seal('harness-secret', { for: 'smoke' })
assert.equal(await secretBox.open(cipher, { for: 'smoke' }), 'harness-secret')
await assert.rejects(() => secretBox.open(cipher, { for: 'other' }), isSecretBoxError)
await assert.rejects(() => createSecretBox({ current: 'v1', keys: { v1: wrongKeyB64 } }).open(cipher, { for: 'smoke' }), isSecretBoxError)

const token = generateOpaqueToken()
const tokenHash = await sha256(token)
assert.equal(await verifyToken(token, tokenHash), true)

const stored = await hashPassword('harness-password', 'harness-pepper')
assert.equal(await verifyPassword('harness-password', stored, 'harness-pepper'), true)

console.log(
  'SMOKE PASS: util crypto round-trip, wrong-key reject, tokens verify, password verify',
)

// @openprim/db — cross-package subpath import resolves through exports → dist
const db = pglite()
await db.$client.exec(
  'CREATE TABLE smoke_items (id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY, name text NOT NULL)',
)
await db.$client.exec("INSERT INTO smoke_items (name) VALUES ('smoke')")
const smokeRows = await db.$client.query('SELECT name FROM smoke_items')
assert.equal(smokeRows.rows[0]?.name, 'smoke')
console.log('SMOKE PASS: db/pglite round-trip via package import')

// @openprim/jobs — saved in a transaction, run once, kept as failed; the same handlers for a queue
import { createJobs, defineJobs, pushSchema as pushJobsSchema } from '@openprim/jobs'
import { consume } from '@openprim/jobs/cf-queues'

const jobsDb = pglite()
await pushJobsSchema(jobsDb)
const jobsRan = []
const jobHandlers = defineJobs({
  'smoke-job': {
    schema: { '~standard': { version: 1, vendor: 'smoke', validate: (value) => ({ value }) } },
    run: ({ ok }, { id }) => { jobsRan.push(id); if (!ok) throw new Error('not ok') },
    tries: 1,
  },
})
const smokeJobs = createJobs({ db: jobsDb, handlers: jobHandlers, onError() {} })
const smokeJobId = await jobsDb.transaction((tx) => smokeJobs.add(tx, 'smoke-job', { ok: true }))
assert.deepEqual(await smokeJobs.run(), { done: 1, failed: 0 })
assert.deepEqual(await smokeJobs.run(), { done: 0, failed: 0 })
const failedJobId = await smokeJobs.add(jobsDb, 'smoke-job', { ok: false })
assert.deepEqual(await smokeJobs.run(), { done: 0, failed: 1 })
assert.deepEqual((await smokeJobs.failed()).items.map(({ id, error }) => ({ id, error })), [{ id: failedJobId, error: 'Error' }])

let jobsAcked = false
await consume(jobHandlers, {
  messages: [{ id: 'smoke-1', body: { type: 'smoke-job', payload: { ok: true } }, attempts: 1, ack() { jobsAcked = true }, retry() {} }],
})
assert.equal(jobsAcked, true)
assert.deepEqual(jobsRan, [smokeJobId, failedJobId, 'smoke-1'])
console.log('SMOKE PASS: jobs are saved with your data, run once and are kept when they fail, also through a queue')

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

// @openprim/auth — sign-in, renewal, a forged token, another website, sign-out
import { createCustomAuth, pushSchema as pushAuthSchema } from '@openprim/auth/engine-custom'

const authDb = pglite()
await pushAuthSchema(authDb)
const authOrigin = 'https://app.example.com'
const auth = createCustomAuth({
  db: authDb,
  origin: authOrigin,
  roles: { viewer: ['content.read'], editor: ['content.publish'] },
  jwtSecrets: ['smoke-jwt-secret'],
  pepper: 'smoke-pepper',
})
const { userId: authUserId } = await auth.createUser({ email: 'smoke@example.com', password: 'smoke-pass', roles: ['editor'] })

/** The cookies that an answer sets, as the browser sends them with its next request. */
const cookiesOf = (answer) => answer.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ')
const authRequest = (cookie, origin = authOrigin) => ({ method: 'POST', headers: new Headers({ origin, cookie }) })

const signInAnswer = new Headers()
await auth.signIn(authRequest(''), { email: 'smoke@example.com', password: 'smoke-pass' }, signInAnswer)
const authCookies = cookiesOf(signInAnswer)
const signedInUser = await auth.require(authRequest(authCookies), 'editor', new Headers())
assert.equal(signedInUser.userId, authUserId)
assert.deepEqual(signedInUser.capabilities, ['content.read', 'content.publish'])

// The access token alone, with another signature: nobody. The rest of it is right, so this tests the signature.
const [authHeader, authPayload] = /access_token=([^;]+)/.exec(authCookies)[1].split('.')
assert.equal(await auth.getSession(authRequest(`access_token=${authHeader}.${authPayload}.${'A'.repeat(43)}`), new Headers()), null)
await assert.rejects(auth.require(authRequest(authCookies, 'https://other.example'), 'viewer', new Headers()), { name: 'WrongOriginError' })

const renewAnswer = new Headers()
const renewedUser = await auth.getSession(authRequest(/refresh_token=[^;]+/.exec(authCookies)[0]), renewAnswer)
assert.equal(renewedUser?.userId, authUserId)
await auth.signOut(authRequest(cookiesOf(renewAnswer)), new Headers())
assert.equal(await auth.getSession(authRequest(cookiesOf(renewAnswer)), new Headers()), null)
console.log('SMOKE PASS: auth signs in, renews, refuses a forged token and another website, and signs out')

// @openprim/tenancy — RLS structural floor + fk fail-closed + triad caps + deny missing membership
import { createTenancy, createMemoryTenancyStore } from '@openprim/tenancy'
import { createFkIsolation } from '@openprim/tenancy/isolation-fk'
import { runInTenant, tenantPolicyDDL } from '@openprim/tenancy/isolation-rls'
import { dbRoles, triadSchema } from '@openprim/tenancy/rbac-triad'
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

const tenancyClient = pglite(tenancyDbSchema)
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
    return tx.execute(sql`SELECT label FROM smoke_tenancy_items`)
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

const triadRbac = dbRoles(tenancyClient)
await triadRbac.seedPermissionCatalog()

const store = createMemoryTenancyStore()
const tenancy = createTenancy({
  store,
  isolation: createFkIsolation({ tables: [tenancyItems] }),
  roles: triadRbac,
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

const { capabilities: adminCaps } = await tenancy.actor(tenant.id, 'admin-user')
assert.ok(adminCaps.includes('tasks:read'))
assert.ok(!adminCaps.includes('billing:manage'))

assert.deepEqual(await tenancy.actor(tenant.id, 'nobody'), { userId: 'nobody', tenantId: tenant.id, capabilities: [] })

console.log('SMOKE PASS: tenancy RLS structural floor + fk fail-closed + triad caps + missing membership deny')

// @openprim/ledger — both debit shapes + host-column target + double-spend-on-retry regression
import {
  appendEntry,
  dbLedger,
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

const ledgerDb = pglite(ledgerSmokeSchema)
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
import { emailChannel } from '@openprim/notifications/email'
import { webPushChannel } from '@openprim/notifications/webpush'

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
const smokeEmailChannel = emailChannel(smokeMail)

let smokeWebpushPosts = 0
const smokeWebpushChannel = webPushChannel({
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
import { dbInbox, notificationsTableSql, notificationsSchema } from '@openprim/notifications/inbox'
const inboxDb = pglite(notificationsSchema)
await inboxDb.$client.exec(notificationsTableSql())
const inboxStore = dbInbox(inboxDb)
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
const inboxChannel = inboxStore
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

const smokeHreflangs = buildHrefLangs(['en', 'he'], (l) => `https://example.com/${l}`)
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
import { openaiCompat } from '@openprim/ai/openai-compat'
import { anthropic } from '@openprim/ai/anthropic'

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

assert.equal(typeof openaiCompat, 'function')
assert.equal(typeof anthropic, 'function')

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
    createQueueConsumer,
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
  const consumer = createQueueConsumer(async () => {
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
  const failConsumer = createQueueConsumer(async () => {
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
  const billingLedger = dbLedger(ledgerDb)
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
  // same-chargeKey replay gets the settled row and short-circuits before the provider. Built once per
  // deps bag (the replay in (b) reuses settleDeps, so it must see the same durable store).
  const makeIntentStore = () => {
    const intents = new Map()
    return {
      async claimIntent(chargeKey, intent) {
        const existing = intents.get(chargeKey)
        if (existing) return existing.status === 'settled' ? { ...existing } : 'pending'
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
    { chargeKey: 'smoke-ord-ca', amount: 1000n, currency: 'usd' },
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
        return { kind: 'settled', chargeKey: 'smoke-ord-1', providerRef: 'p1', amount: 10000n }
      },
    }),
    ledger: billingLedger,
    intentStore: makeIntentStore(), // ONE durable store across settle + replay (floor #6)
  }
  const chargeReq = { chargeKey: 'smoke-ord-1', amount: 10000n, currency: 'ils' }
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
          amount: 7000n,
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
          amount: 10000n,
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
          amount: 7000n,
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
          amount: 3000n,
        }
      },
    }),
    ledger: billingLedger,
  }
  const refundReq = {
    refundKey: 'smoke-provcall-key',
    chargeKey: 'smoke-ord-1',
    refundId: 're_smoke',
    amount: 3000n, currency: 'USD',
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
          amount: 3000n,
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
      { chargeKey: 'smoke-ord-1', amount: 0n },
      { ledger: billingLedger },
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
import { createSelfManaged } from '@openprim/marketing/self-managed'
import { brevo as makeMarketingBrevoAdapter } from '@openprim/marketing/brevo'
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
  const selfManaged = createSelfManaged({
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
  const legalFloorAdapter = createSelfManaged({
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
  const selfManagedDb = createSelfManaged({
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
import { dbSubmissions, listSubmissions, recordSubmission, formsSchema } from '@openprim/forms/store'

const smokeFormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'msg', type: 'textarea', label: 'Message', max: 500 },
  ],
  antispam: { honeypot: 'website', minFillMs: 2000 },
}

const smokeDefined = defineForm(smokeFormDef)
assert.equal(smokeDefined, smokeFormDef)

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
const formsDb = pglite(formsSchema)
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
const formsStore = dbSubmissions(formsDb)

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

const smokeListClean = await listSubmissions(formsDb, system, 'contact')
assert.equal(smokeListClean.items.length, 1) // spam excluded by default
const smokeListAll = await listSubmissions(formsDb, system, 'contact', { includeSpam: true })
assert.equal(smokeListAll.items.length, 2) // data-loss floor: the spam submission IS stored

console.log('SMOKE PASS: forms define/validate drop-undeclared + honeypot/time-trap + store quarantine round-trip')


// @openprim/util W2 capability extensions — health aggregator, maintenance guard, error copy
import { aggregateHealth } from '@openprim/util/health'
import { maintenanceGuard } from '@openprim/util/maintenance'
import { errorCopy } from '@openprim/util'

const smokeHealth = await aggregateHealth([
  { name: 'db', check: async () => {} },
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


// @openprim/{db,cache}/health — the checks for a health page (db SELECT 1, cache set/get/del)
import { handleHealth } from '@openprim/util/health'
import { dbHealth } from '@openprim/db/health'
import { cacheHealth } from '@openprim/cache/health'

const smokePglite = pglite()
const smokeCacheBackend = createMemoryBackend()
const smokeProbes = await aggregateHealth([
  dbHealth(smokePglite),
  cacheHealth(createCache(smokeCacheBackend)),
])
assert.equal(smokeProbes.status, 'ok') // both reachable
assert.equal(smokeProbes.checks.find((c) => c.name === 'db')?.status, 'ok')
assert.equal(smokeProbes.checks.find((c) => c.name === 'cache')?.status, 'ok')

// a database that does not answer is a 503, without the error of the driver
const smokeDbDown = await handleHealth([dbHealth({
  execute: async () => {
    throw new Error('postgres://user:hunter2@db.internal/prod')
  },
})])
assert.equal(smokeDbDown.status, 503)
assert.ok(!(await smokeDbDown.text()).includes('hunter2'))

console.log('SMOKE PASS: a health page asks the database and the cache, and keeps errors to itself')

// @openprim/menus — the server side of the menu editor. By its file, because the root of the repository does not depend on this package.
import { pushSchema as pushMenusSchema } from '../packages/menus/dist/index.js'
import { handleMenus } from '../packages/menus/dist/http.js'

await pushMenusSchema(smokePglite)
const menusSite = 'https://app.example.com'
const askMenus = (query, init, capabilities = ['menus.manage']) => handleMenus(
  new Request(`${menusSite}/api/menus?${new URLSearchParams(query)}`, init),
  { db: smokePglite, origin: menusSite, actor: () => ({ userId: 'editor-1', capabilities }) },
)
const newMenu = (origin) => ({ method: 'POST', headers: { origin }, body: JSON.stringify({ key: 'main', label: 'Main' }) })
const mainMenu = { call: 'getMenuTree', input: JSON.stringify({ key: 'main' }) }
assert.equal((await askMenus({ call: 'createMenu' }, newMenu('https://other.example'))).status, 403)
assert.equal((await askMenus({ call: 'createMenu' }, newMenu(menusSite), [])).status, 403)
const createdMenu = await askMenus({ call: 'createMenu' }, newMenu(menusSite))
assert.equal(createdMenu.status, 200)
const shownMenu = await (await askMenus(mainMenu)).json()
assert.equal(shownMenu.getMenuTree.menu.id, (await createdMenu.json()).createMenu.id)
assert.deepEqual(shownMenu.getMenuTree.items, [])
console.log('SMOKE PASS: menus are made and read at one address, only from our own site and with the right')

// @openprim/visits — a page view on its way from the signed page to the numbers.
import { createVisitCounter, markPage, pushSchema as pushVisitsSchema, readVisits } from '../packages/visits/dist/index.js'
import { visitHandler } from '../packages/visits/dist/http.js'

await pushVisitsSchema(smokePglite)
let savingVisits
const visitHandle = visitHandler({
  counter: createVisitCounter({ timeZone: 'UTC', collectMs: 0 }),
  secret: 'smoke-secret',
  db: () => smokePglite,
  waitUntil: (work) => { savingVisits = work },
})
const reportOfVisit = async (secret) => visitHandle(new Request('https://app.example.com/api/visit', {
  method: 'POST',
  body: JSON.stringify({ ...await markPage(secret, '/about/'), arrived: true, from: 'news.example' }),
}))
assert.equal((await reportOfVisit('another secret')).status, 400)
assert.equal(savingVisits, undefined)
assert.equal((await reportOfVisit('smoke-secret')).status, 204)
await savingVisits
const smokeVisits = await readVisits(smokePglite, { days: 2, timeZone: 'UTC' })
assert.deepEqual(smokeVisits.pages, [{ name: '/about', amount: 1 }])
assert.deepEqual(smokeVisits.sources, [{ name: 'news.example', amount: 1 }])
console.log('SMOKE PASS: a view of a signed page is counted, and one with a made-up signature is not')

// @openprim/webhooks — an event is signed and sent once, and never to a private address.
import { createWebhooks, pushSchema as pushWebhooksSchema } from '../packages/webhooks/dist/index.js'

await pushWebhooksSchema(smokePglite)
const sentWebhooks = []
const smokeWebhooks = createWebhooks({
  db: smokePglite,
  secret: 'only-for-the-smoke-test-32-characters',
  fetch: async (url, init) => {
    sentWebhooks.push(new Request(url, init))
    return new Response(null, { status: 204 })
  },
  events: ['order.paid'],
  userAgent: 'Smoke-Webhooks',
  appWebhooks: true,
})
const webhookAdmin = { userId: 'admin-1', capabilities: ['webhooks.manage'] }
await assert.rejects(smokeWebhooks.add(webhookAdmin, { name: 'Metadata', url: 'https://169.254.169.254/latest', events: ['order.paid'] }))
await assert.rejects(smokeWebhooks.add({ userId: 'visitor-1', capabilities: [] }, { name: 'Shop', url: 'https://example.com/hook', events: ['order.paid'] }))
const { webhook: smokeWebhook } = await smokeWebhooks.add(webhookAdmin, { name: 'Shop', url: 'https://example.com/hook', events: ['order.paid'] })
await smokeWebhooks.queue([{ id: 'order-1-paid', type: 'order.paid', timestamp: new Date(), data: { order: 1 } }])
await smokeWebhooks.deliver()
await smokeWebhooks.deliver()
assert.equal(sentWebhooks.length, 1)
assert.match(sentWebhooks[0].headers.get('webhook-signature'), /^v1,/)
assert.equal((await smokeWebhooks.deliveries(webhookAdmin, smokeWebhook.id)).deliveries[0].state, 'delivered')
console.log('SMOKE PASS: a webhook is signed and sent once, and a private address is refused')

// @openprim/sandbox — code of a customer sees its input and the functions it was given, and nothing of this process.
import { threadSandbox } from '../packages/sandbox/dist/adapters/node.js'

const runInSandbox = (name) => smokeSandbox.run(
  { place: 'smoke', digest: 'smoke-1', name, input: 'Dana', limits: { steps: 100, memoryBytes: 8 * 1024 * 1024, calls: 5, timeMs: 8_000 } },
  {
    code: async () => `export default {
      greet: async (name, host) => 'Hello ' + name + ' from ' + await host.call('city', name),
      peek: () => [typeof process, typeof require, typeof fetch, typeof globalThis.constructor.constructor('return this')().process],
      forever: () => { for (;;); },
    }`,
    call: async (method) => (method === 'city' ? 'Haifa' : null),
  },
)
const smokeSandbox = threadSandbox()
const greeted = await runInSandbox('greet')
assert.equal(greeted.ok && greeted.value, 'Hello Dana from Haifa')
const peeked = await runInSandbox('peek')
assert.deepEqual(peeked.ok ? peeked.value : peeked.fault, peeked.ok ? ['undefined', 'undefined', 'undefined', 'undefined'] : 'code')
const endless = await runInSandbox('forever')
assert.equal(endless.ok, false)
assert.equal(endless.fault, 'code')
console.log('SMOKE PASS: foreign code runs with limits and sees nothing of the process')


// @openprim/content W2 capability extensions — settings KV, migrate backup/restore (admin-gated at the seam); and @openprim/consent
import { dbSettings, settingsTableSql, settingsSchema, SettingsValidationError } from '@openprim/content/settings'
import { parseConsent } from '@openprim/consent'
import { exportContent, importContent, ContentMigrateError } from '@openprim/content/migrate'
import { contentSchema, pushSchema as pushContentSchema } from '@openprim/content'
import { isPermissionDeniedError, system } from '@openprim/util/actor'

// settings — typed KV round-trip + prototype-pollution key floor (security)
const contentSettingsDb = pglite(settingsSchema)
await contentSettingsDb.$client.exec(settingsTableSql())
const settingsStore = dbSettings(contentSettingsDb)
await settingsStore.set('site.name', 'Acme')
assert.equal(await settingsStore.get('site.name'), 'Acme')
let settingsRejected = false
try { await settingsStore.set('__proto__', 1) } catch (e) { settingsRejected = e instanceof SettingsValidationError }
assert.equal(settingsRejected, true) // prototype-pollution key rejected
assert.equal(({}).polluted, undefined)

// consent — parseConsent forces categories.necessary:true even when the attacker blob sets it false (trust boundary)
const smokeConsent = parseConsent({ categories: { necessary: false, analytics: true }, recordedAt: '2026-06-19T00:00:00.000Z', version: '1' })
assert.ok(smokeConsent && smokeConsent.categories.necessary === true)
assert.equal(smokeConsent.categories.analytics, true) // non-necessary categories preserved as-set

// migrate — admin-gated full dump + restore round-trip over packaged dist → db/dist → pglite
const contentMigrateDb = pglite(contentSchema)
await pushContentSchema(contentMigrateDb)
const contentAdmin = { userId: 'admin-1', capabilities: ['content.export', 'content.import'] }
const contentSanitize = (raw) => raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')

// an export needs its right
let exportRejected = false
try { await exportContent(contentMigrateDb, { userId: 'u', capabilities: ['content.import'] }) } catch (e) { exportRejected = isPermissionDeniedError(e) }
assert.equal(exportRejected, true)

// import → export round-trip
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
const smokeImport = await importContent(contentMigrateDb, contentAdmin, smokeArchive, { mode: 'merge', sanitize: contentSanitize })
assert.equal(smokeImport.imported, 1)
const smokeExport = await exportContent(contentMigrateDb, contentAdmin)
assert.equal(smokeExport.entries.length, 1)
assert.equal(smokeExport.entries[0].author, 'orig-author') // full-fidelity restore
assert.ok(!smokeExport.entries[0].body.includes('<script>')) // sanitized on restore (XSS floor)

// an import needs its own right
let importEscalationRejected = false
try {
  await importContent(contentMigrateDb, { userId: 'u', capabilities: ['content.export'] }, smokeArchive, { mode: 'merge', sanitize: contentSanitize })
} catch (e) { importEscalationRejected = isPermissionDeniedError(e) }
assert.equal(importEscalationRejected, true)

// replace mode requires a TransactionalDatabase (data-loss floor) — a query-only handle is rejected before any wipe
let replaceGuardOk = false
try {
  await importContent(
    { select: () => contentMigrateDb.select(), insert: () => contentMigrateDb.insert(), delete: () => contentMigrateDb.delete(), execute: (q) => contentMigrateDb.execute(q) },
    contentAdmin, smokeArchive, { mode: 'replace', sanitize: contentSanitize },
  )
} catch (e) { replaceGuardOk = e instanceof ContentMigrateError }
assert.equal(replaceGuardOk, true)

console.log('SMOKE PASS: content settings pollution-floor + consent necessary:true + migrate admin-gated export/import round-trip + sanitize-on-restore + replace tx-guard')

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

const catalogDb = pglite(catalogSchema)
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
  dbCart,
  pushSchema as pushCartSchema,
} from '@openprim/commerce-cart/store-db'

const SMOKE_VARIANT_A = '11111111-1111-4111-8111-111111111111'
const SMOKE_VARIANT_B = '22222222-2222-4222-8222-222222222222'

const cartSmokeDb = pglite(cartSchema)
await pushCartSchema(cartSmokeDb)
const cartSmokeStore = dbCart(cartSmokeDb)
const smokeCartId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

let smokeCart = await applyToCart(cartSmokeStore, { cartId: smokeCartId }, {
  type: 'addLine',
  variantId: SMOKE_VARIANT_A,
  qty: 2,
  price: { amount: 1000n, currency: 'USD', priceMode: 'inclusive' },
})
smokeCart = await applyToCart(cartSmokeStore, { cartId: smokeCartId }, {
  type: 'addLine',
  variantId: SMOKE_VARIANT_B,
  qty: 1,
  price: { amount: 500n, currency: 'USD', priceMode: 'inclusive' },
})
assert.equal(typeof smokeCart.subtotal, 'bigint')
assert.equal(smokeCart.subtotal, 2500n)

let smokeMixedCurrency = false
try {
  await applyToCart(cartSmokeStore, { cartId: smokeCartId }, {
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
const smokeAdd = (qty, amount) => ({ type: 'addLine', variantId: SMOKE_VARIANT_A, qty, price: { amount, currency: 'USD', priceMode: 'inclusive' } })
await applyToCart(smokeMemStore, { cartId: 'smoke-guest-cart' }, smokeAdd(2, 1000n))
await applyToCart(smokeMemStore, { userId: 'smoke-user' }, smokeAdd(1, 1200n))
const smokeMerged = await smokeMemStore.merge('smoke-guest-cart', 'smoke-user')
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
const inventoryDb = pglite(inventorySchema)
await pushInventorySchema(inventoryDb)
await inventoryDb.transaction((tx) => setInventory(tx, { variantId: INVENTORY_SKU, quantityTotal: 3 }))

const smokeNow = new Date()
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { variantId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-1', now: smokeNow }),
)
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { variantId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-2', now: smokeNow }),
)

let smokeInventoryOversold = false
try {
  await inventoryDb.transaction((tx) =>
    inventoryReserve(tx, { variantId: INVENTORY_SKU, qty: 2, holderRef: 'smoke-3', now: smokeNow }),
  )
} catch (e) {
  smokeInventoryOversold = isOversoldError(e)
}
assert.equal(smokeInventoryOversold, true)
assert.equal(await getAvailability(inventoryDb, INVENTORY_SKU), 1)

const smokeReservation = await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { variantId: INVENTORY_SKU, qty: 1, holderRef: 'smoke-consume', now: smokeNow }),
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
await inventoryDb.transaction((tx) => setInventory(tx, { variantId: UNLIMITED_SKU, quantityTotal: null }))
await inventoryDb.transaction((tx) =>
  inventoryReserve(tx, { variantId: UNLIMITED_SKU, qty: 999, holderRef: 'smoke-unlimited', now: smokeNow }),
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
const ordersDb = pglite(ordersSchema)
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

const smokePaid = await getOrderById(ordersDb, { userId: ORDERS_BUYER, capabilities: [] }, smokeCreated.id)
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
  system,
  smokeCreated.id,
  [{ orderLineId: smokeLineId, qty: 1, amount: 60n }],
  smokeRefundPort,
)

const smokePartial = await getOrderById(ordersDb, system, smokeCreated.id)
assert.equal(smokePartial?.status, 'partially_refunded')

let smokeOverRefund = false
try {
  await executeOrderRefund(
    ordersDb,
    system,
    smokeCreated.id,
    [{ orderLineId: smokeLineId, qty: 1, amount: 60n }],
    smokeRefundPort,
  )
} catch (e) {
  smokeOverRefund = isRefundExceedsPaidError(e)
}
assert.equal(smokeOverRefund, true)

console.log(
  'SMOKE PASS: commerce-orders createOrder + integrity + claimForCharge + markPaid + recordStep + executeRefund + over-refund guard',
)

// @openprim/commerce-promotions: save a promotion, check a code, use it, give it back
import {
  checkPromo, createPromotion, getPromotion, promotionsSchema, pushSchema as pushPromotionsSchema, redeemPromo, releasePromo,
} from '@openprim/commerce-promotions'

const promotionsDb = pglite(promotionsSchema)
await pushPromotionsSchema(promotionsDb)
const { promotion: smokePromo } = await promotionsDb.transaction((tx) => createPromotion(tx, { vendorId: null }, {
  operationId: 'smoke',
  definition: { code: 'SMOKE10', kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, maxUses: 1 },
}))
const smokePromoQuestion = { code: 'smoke10', userId: 'user-smoke-promotions', cart: { currency: 'USD', lines: [{ lineId: 'line-1', unitPrice: 1000n, qty: 1, vendorId: null }] } }
const smokePromoUses = async () => (await getPromotion(promotionsDb, { vendorId: null, promoId: smokePromo.id })).uses
assert.equal((await checkPromo(promotionsDb, smokePromoQuestion)).discount.total, 100n)
assert.equal((await promotionsDb.transaction((tx) => redeemPromo(tx, { ...smokePromoQuestion, checkoutId: 'order-1' }))).ok, true)
assert.deepEqual(await checkPromo(promotionsDb, smokePromoQuestion), { ok: false, reason: 'quota_exhausted' })
assert.equal(await smokePromoUses(), 1)
assert.equal(await promotionsDb.transaction((tx) => releasePromo(tx, 'order-1')), true)
assert.equal(await smokePromoUses(), 0)
console.log('SMOKE PASS: commerce-promotions checkPromo + redeemPromo + releasePromo')

// @openprim/commerce-fulfillment — pushSchema (orders + fulfillment) + digital grant + voucher issue + createShipment
import {
  createShipment,
  createVoucherCodes,
  fulfillmentDbSchema,
  grantDigitalAccess,
  issueVoucher,
  ownerKeyOf,
  pushSchema as pushFulfillmentSchema,
} from '@openprim/commerce-fulfillment'
import { createMemoryStorageAdapter } from '@openprim/commerce-fulfillment/testing'

const FULFILLMENT_ORDER_ID = '99999999-9999-4999-8999-999999999999'
const FULFILLMENT_BUYER = '88888888-8888-4888-8888-888888888888'
const fulfillmentDb = pglite(fulfillmentDbSchema)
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
const smokeVoucherCodes = createVoucherCodes('smoke-secret-smoke-secret-smoke-')
assert.equal(await smokeVoucherCodes.read(await smokeVoucherCodes.sign(smokeVouchers[0].id, { validFor: '5m' })), smokeVouchers[0].id)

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

assert.equal(typeof createMemoryStorageAdapter, 'function')

console.log(
  'SMOKE PASS: commerce-fulfillment orders+fulfillment pushSchema + digital grant + voucher issue + createShipment + testing',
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

const reviewsDb = pglite(reviewsSchema)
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

// ── @openprim/commerce-checkout — full digital spine: startCheckout → ingestWebhook → createSettlementDispatch ──
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { nodePg } from '@openprim/db/node-pg'
import pg from 'pg'
import {
  checkoutDbSchema,
  pushSchema as pushCheckoutSchema,
  startCheckout,
} from '@openprim/commerce-checkout'
import { createSettlementDispatch } from '@openprim/commerce-checkout/webhook'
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
    const db = nodePg(pool, checkoutDbSchema)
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
      async append(input) {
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
      currency: 'USD',
      buyerCountry: 'DE',
      idempotencyKey: crypto.randomUUID(),
    })
    assert.equal(started.clientSecret, 'sec_smoke_checkout')

    const dedup = createPgDedupStore(pool)
    const dispatch = createSettlementDispatch(checkoutDeps)
    const eventId = 'smoke-checkout-settlement-1'
    const [startedOrderRow] = await db.select().from(order).where(eq(order.id, started.orderId))
    const settlementEvent = {
      eventId,
      kind: 'settlement',
      chargeKey: `charge:${encodeURIComponent(started.orderId)}`,
      providerRef: 'pi_smoke_settled',
      amount: startedOrderRow.total,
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
      },
    )
    assert.equal(firstWebhook.status, 200)

    const [paidRow] = await db.select().from(order).where(eq(order.id, started.orderId))
    assert.equal(paidRow?.status, 'paid')

    const grantCount = async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*)::int AS count FROM access_grant WHERE order_id = ${started.orderId}::uuid
      `)
      return Number(res[0]?.count ?? 0)
    }
    assert.equal(await grantCount(), 1)

    const redelivery = await ingestWebhook(
      new Request('https://smoke/checkout-webhook', { method: 'POST', body: '{}' }),
      {
        provider: webhookProvider,
        dedupStore: dedup,
        dispatch,
        ledger: checkoutLedger,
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
  'SMOKE PASS: @openprim/commerce-checkout digital spine startCheckout→ingestWebhook→createSettlementDispatch exactly-once',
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
const MP_ADMIN = system

const mpDb = pglite(marketplaceDbSchema)
await pushMarketplaceSchema(mpDb)
await pushCatalogSchema(mpDb)
await pushOrdersSchema(mpDb)

const mpVendorA = await mpDb.transaction((tx) =>
  applyAsVendor(tx, { ownerUserId: MP_USER_A, name: 'Smoke Shop A' }),
)
const mpVendorB = await mpDb.transaction((tx) =>
  applyAsVendor(tx, { ownerUserId: MP_USER_B, name: 'Smoke Shop B' }),
)
await mpDb.transaction((tx) => approveVendor(tx, MP_ADMIN, mpVendorA.id))
await mpDb.transaction((tx) => approveVendor(tx, MP_ADMIN, mpVendorB.id))

const mpProductA = await mpDb.transaction((tx) =>
  createVendorProduct(tx, { userId: MP_USER_A, capabilities: [] }, {
    kind: 'physical',
    slug: 'smoke-mp-a',
    title: 'Smoke Product A',
    vendorId: mpVendorB.id,
  }),
)
const mpProductB = await mpDb.transaction((tx) =>
  createVendorProduct(tx, { userId: MP_USER_B, capabilities: [] }, {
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
    updateVendorProduct(tx, { userId: MP_USER_B, capabilities: [] }, mpProductA.id, { title: 'Stolen' }),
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

const mpOrdersA = await getVendorOrders(mpDb, { userId: MP_USER_A, capabilities: [], vendorId: mpVendorB.id })
assert.equal(mpOrdersA.items.length, 1)
assert.equal(mpOrdersA.items[0]?.lines[0]?.vendorId, mpVendorA.id)
assert.ok(
  mpOrdersA.items.every((o) => o.lines.every((line) => line.vendorId === mpVendorA.id)),
)

await mpDb.transaction((tx) => setVendorCommissionRate(tx, MP_ADMIN, mpVendorA.id, 1500))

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

await mpDb.transaction((tx) => suspendVendor(tx, MP_ADMIN, mpVendorB.id))

let mpSuspendedBlocked = false
try {
  await assertVendorCanSell(mpDb, mpVendorB.id)
} catch (e) {
  mpSuspendedBlocked = isVendorStateError(e)
}
assert.equal(mpSuspendedBlocked, true)

const mpOrdersOnlyDb = pglite(ordersSchema)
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

// @openprim/fields — define a group + migration SQL (packaged dist)
import {
  defineFieldGroup as defineFieldsGroup,
  fieldsMigrationSql,
  pushSchema as pushFieldsSchema,
  recordFields,
  registerFieldGroups,
} from '@openprim/fields'
import { registerContentTypes, remove as removeEntry } from '@openprim/content'
import { loadEntry, saveEntry } from '@openprim/content/fields'
import { countTerms, createTerm } from '@openprim/taxonomy'

const fieldsSmokeGroup = defineFieldsGroup({
  key: 'attrs',
  label: 'Attrs',
  location: { entityType: 'product' },
  fields: [{ type: 'text', key: 'material', label: 'Material' }],
})
assert.equal(fieldsSmokeGroup.origin, 'code')
assert.equal(fieldsSmokeGroup.fields[0]?.type, 'text')
assert.ok(fieldsMigrationSql('postgres').length > 0)
console.log(
  'SMOKE PASS: fields defineFieldGroup + fieldsMigrationSql non-empty via package import',
)

// content and fields next to each other: neither knows the other, and the app puts them together
await pushFieldsSchema(contentMigrateDb)
await registerContentTypes(contentMigrateDb, [{ key: 'lamp', name: 'Lamp', public: true }])
await registerFieldGroups(contentMigrateDb, [{ key: 'lamp_attrs', label: 'Lamp', location: { entityType: 'content' }, fields: [{ type: 'text', key: 'material', label: 'Material' }] }])
const lampEditor = { userId: 'lamp-editor', capabilities: ['lamp.create', 'lamp.read', 'lamp.editOwn', 'fields.edit'] }
const lampOptions = { sanitize: contentSanitize, fields: recordFields({ sanitize: contentSanitize }) }
const lamp = await saveEntry(contentMigrateDb, lampEditor, null, { type: 'lamp', slug: 'desk', title: 'Desk lamp', body: '', fields: { lamp_attrs: { material: 'Oak' } } }, lampOptions)
const lampSaved = await saveEntry(contentMigrateDb, lampEditor, lamp.entry.id, { fields: { lamp_attrs: { material: 'Ash' } } }, { ...lampOptions, version: lamp.version })
assert.deepEqual(lampSaved.fields, { lamp_attrs: { material: 'Ash' } })
assert.deepEqual(await loadEntry(contentMigrateDb, lampEditor, lamp.entry.id, lampOptions), lampSaved)
await assert.rejects(saveEntry(contentMigrateDb, lampEditor, lamp.entry.id, { title: 'Late' }, { ...lampOptions, version: lamp.version }), { code: 'stale-version' })
await assert.rejects(loadEntry(contentMigrateDb, lampEditor, lamp.entry.id), TypeError)
console.log('SMOKE PASS: content loads and saves entries with recordFields of fields, and names the option when it is missing')

// content and taxonomy: pushSchema of content made the tables, an entry takes terms, and deleting it leaves none behind
await registerContentTypes(contentMigrateDb, [{ key: 'chair', name: 'Chair', public: true, taxonomies: ['room'] }])
const kitchen = await createTerm(contentMigrateDb, { userId: 'manager', capabilities: ['taxonomy.manage'] }, { taxonomy: 'room', slug: 'kitchen', name: 'Kitchen' })
const chairEditor = { userId: 'chair-editor', capabilities: ['chair.create', 'chair.read', 'chair.editOwn', 'chair.manageTerms', 'chair.deleteOwn'] }
const chair = await saveEntry(contentMigrateDb, chairEditor, null, { type: 'chair', slug: 'stool', title: 'Stool', body: '', termIds: [kitchen.id] }, lampOptions)
assert.deepEqual(chair.entry.terms, [kitchen])
const chairsInKitchen = async () => (await countTerms(contentMigrateDb, { taxonomy: 'room', entityType: 'content' })).get(kitchen.id)
assert.equal(await chairsInKitchen(), 1)
await removeEntry(contentMigrateDb, chairEditor, chair.entry.id)
assert.equal(await chairsInKitchen(), 0)
console.log('SMOKE PASS: entries of content have terms of taxonomy, and lose them when they are deleted')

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

// @openprim/i18n-translator
import { hashSource } from '@openprim/i18n-content'
import { translateOutdated } from '@openprim/i18n-translator'

const hash = await hashSource('hello')
assert.ok(typeof hash === 'string' && hash.length > 0)
assert.equal(typeof translateOutdated, 'function')
console.log('SMOKE PASS: i18n-content hashSource + i18n-translator translateOutdated exported via package import')

// The preceding in-process fixtures are complete. Drain every owned PGlite
// runtime through its public teardown API before starting independent native proofs.
// Async callbacks capture synchronous and asynchronous close failures alike;
// all clients settle before a failure is propagated. This is not a memory-release
// or historical Xvfb-causality assertion.
const completedPgliteClosures = await Promise.allSettled([
  db,
  jobsDb,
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
await import('../packages/commerce-marketplace/tools/manual-smoke.mjs')
await import('../packages/commerce-marketplace/tools/programs-smoke.mjs')

await import('../packages/commerce-marketplace/tools/conversions-smoke.mjs')

await import('../packages/commerce-marketplace/tools/signup-screening-smoke.mjs')

await import('../packages/commerce-marketplace/tools/welcome-smoke.mjs')


await import('../packages/commerce-marketplace/tools/signup-conversions-smoke.mjs')

await import('../packages/commerce-marketplace/tools/commitments-smoke.mjs')

await import('./order-pricing-smoke.mjs')

await import('../packages/commerce-orders/tools/order-finance-smoke.mjs')

await import('../packages/commerce-marketplace/tools/purchase-smoke.mjs')

await import('../packages/commerce-marketplace/tools/seller-profiles-smoke.mjs')

await import('../packages/commerce-marketplace/tools/seller-financial-smoke.mjs')
await import('../packages/invoicing/tools/issuers-smoke.mjs')

await import('../packages/invoicing/tools/documents-smoke.mjs')

await import('../packages/commerce-marketplace-react/tools/purchase-smoke.mjs')
await import('../packages/commerce-marketplace/tools/documents-smoke.mjs')

await import('../packages/commerce-orders/tools/contract-smoke.mjs')

await import('../packages/commerce-marketplace-react/tools/settlement-smoke.mjs')

await import('../packages/affiliate-react/tools/programs-smoke.mjs')

await import('../packages/commerce-marketplace/tools/public-catalog-smoke.mjs')


await import('../packages/auth/tools/user-reactivation-smoke.mjs')

await import('../packages/billing/tools/stripe-refund-recovery-smoke.mjs')
await import('../packages/billing/tools/stripe-charge-read-smoke.mjs')
await import('../packages/billing/tools/paypal-webhook-smoke.mjs')

await import('../packages/uploads/tools/storage-postgres-smoke.mjs')

await import('../packages/mail/tools/resend-smoke.mjs')
