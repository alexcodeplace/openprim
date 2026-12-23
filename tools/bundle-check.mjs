import { assertGoogleSdkFreeBundle } from './ai-google-bundle-contract.mjs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { writeFileSync, rmSync } from 'node:fs'

// Entry imports ONLY core + /rtl. It must NOT pull in /format.
const entry = 'tmp-entry.mjs'
writeFileSync(
  entry,
  "import { createI18n } from '@openprim/i18n'; import { dir } from '@openprim/i18n/rtl'; globalThis.x = [createI18n, dir('he')];",
)

const result = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(entry)

const out = result.outputFiles[0].text
if (out.includes('formatCurrency') || out.includes('DateTimeFormat')) {
  console.error('TREE-SHAKE FAIL: /format code leaked into a bundle that only imported core + /rtl')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: /format excluded when only core + /rtl imported')

// @openprim/i18n core — must NOT pull zod (/zod) nor zustand (/store peers)
const i18nCoreEntry = 'tmp-i18n-core-entry.mjs'
writeFileSync(
  i18nCoreEntry,
  "import { createI18n, t } from '@openprim/i18n'; globalThis.x = [createI18n, t];",
)

const i18nCoreResult = await build({
  entryPoints: [i18nCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(i18nCoreEntry)

const i18nCoreOut = i18nCoreResult.outputFiles[0].text
for (const token of ['createZodErrorMap', 'zod', 'zustand', 'createLocaleStore', 'createBundleLoader']) {
  if (i18nCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: i18n core bundle contains opt-in subpath token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: i18n core excludes /zod and /store peers')

// Entry imports ONLY @openprim/util/crypto. It must NOT pull in /password.
const utilEntry = 'tmp-util-entry.mjs'
writeFileSync(
  utilEntry,
  "import { encryptSecret, decryptSecret } from '@openprim/util/crypto'; globalThis.x = [encryptSecret, decryptSecret];",
)

const utilResult = await build({
  entryPoints: [utilEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(utilEntry)

const utilOut = utilResult.outputFiles[0].text
if (/pbkdf2/i.test(utilOut)) {
  console.error(
    'TREE-SHAKE FAIL: /password code leaked into a bundle that only imported /crypto',
  )
  process.exit(1)
}
console.log('TREE-SHAKE PASS: /password excluded when only /crypto imported')

const utilCore = await build({
  stdin: {
    contents: "import * as util from '@openprim/util'; globalThis.util = util;",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
})
if (Object.keys(utilCore.metafile.inputs).some((input) => /\/parse5\/|\/util\/dist\/template\.js$/.test(input))) {
  throw new Error('Util root bundle imported the HTML template parser')
}
console.log('TREE-SHAKE PASS: util root excludes the HTML template parser')

// @openprim/util/datetime — must NOT pull util/timezone (R-only apps tree-shake the V leaf)
const utilDatetimeEntry = 'tmp-util-datetime-entry.mjs'
writeFileSync(
  utilDatetimeEntry,
  "import { civilDateInZone } from '@openprim/util/datetime'; globalThis.x = civilDateInZone;",
)

const utilDatetimeResult = await build({
  entryPoints: [utilDatetimeEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(utilDatetimeEntry)

const utilDatetimeOut = utilDatetimeResult.outputFiles[0].text
for (const token of ['listSupportedTimezones', 'groupTimezonesByContinent', 'supportedValuesOf']) {
  if (utilDatetimeOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: util/datetime bundle contains util/timezone leaf token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: util/datetime excludes the util/timezone leaf')

// @openprim/jobs core — zero heavy deps (no CF, drizzle, zod)
const jobsEntry = 'tmp-jobs-entry.mjs'
writeFileSync(
  jobsEntry,
  "import { createJobRegistry, TerminalJobError } from '@openprim/jobs'; globalThis.x = [createJobRegistry, TerminalJobError];",
)

const jobsResult = await build({
  entryPoints: [jobsEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(jobsEntry)

const jobsOut = jobsResult.outputFiles[0].text
const jobsBytes = Buffer.byteLength(jobsOut, 'utf8')
const forbidden = ['@cloudflare/', 'drizzle-orm', 'zod']
for (const token of forbidden) {
  if (jobsOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: jobs core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (jobsBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: jobs core bundle too large (${jobsBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: jobs core bundle ${jobsBytes} bytes, no CF/db/zod`)

// @openprim/cache core — zero host SDK deps
const cacheCoreEntry = 'tmp-cache-core-entry.mjs'
writeFileSync(
  cacheCoreEntry,
  "import { createCache, namespace } from '@openprim/cache'; globalThis.x = [createCache, namespace];",
)

const cacheCoreResult = await build({
  entryPoints: [cacheCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(cacheCoreEntry)

const cacheCoreOut = cacheCoreResult.outputFiles[0].text
const cacheCoreBytes = Buffer.byteLength(cacheCoreOut, 'utf8')
const cacheCoreForbidden = ['@cloudflare/', 'ioredis']
for (const token of cacheCoreForbidden) {
  if (cacheCoreOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: cache core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (cacheCoreBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: cache core bundle too large (${cacheCoreBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: cache core bundle ${cacheCoreBytes} bytes, no CF/ioredis`)

// @openprim/cache/memory — zero host SDK deps
const cacheMemoryEntry = 'tmp-cache-memory-entry.mjs'
writeFileSync(
  cacheMemoryEntry,
  "import { createMemoryBackend } from '@openprim/cache/memory'; globalThis.x = createMemoryBackend;",
)

const cacheMemoryResult = await build({
  entryPoints: [cacheMemoryEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(cacheMemoryEntry)

const cacheMemoryOut = cacheMemoryResult.outputFiles[0].text
const cacheMemoryBytes = Buffer.byteLength(cacheMemoryOut, 'utf8')
for (const token of cacheCoreForbidden) {
  if (cacheMemoryOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: cache/memory bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (cacheMemoryBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: cache/memory bundle too large (${cacheMemoryBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: cache/memory bundle ${cacheMemoryBytes} bytes, no CF/ioredis`)

// @openprim/query-react/prefetch — headless helper only; must not pull
// persistence/storage code or any UI surface.
const queryPrefetchEntry = 'tmp-query-prefetch-entry.mjs'
writeFileSync(
  queryPrefetchEntry,
  "import { usePrefetchOnIntent } from './packages/query-react/dist/prefetch.js'; globalThis.x = [usePrefetchOnIntent];",
)

const queryPrefetchResult = await build({
  entryPoints: [queryPrefetchEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['@tanstack/react-query', 'react'],
})
rmSync(queryPrefetchEntry)

const queryPrefetchOut = queryPrefetchResult.outputFiles[0].text
const queryPrefetchBytes = Buffer.byteLength(queryPrefetchOut, 'utf8')
for (const token of [
  'installPersistence',
  'localStorage',
  '@openprim/ui-primitives',
  'web-vitals',
]) {
  if (queryPrefetchOut.includes(token)) {
    console.error(`HEADLESS FAIL: query-react/prefetch bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (queryPrefetchBytes > 8 * 1024) {
  console.error(`HEADLESS FAIL: query-react/prefetch bundle too large (${queryPrefetchBytes} bytes)`)
  process.exit(1)
}
console.log(`HEADLESS PASS: query-react/prefetch ${queryPrefetchBytes} bytes, no persistence/UI deps`)

// @openprim/perf-react — web-vitals stays external; bundle remains a tiny
// headless beacon wrapper.
const perfReactEntry = 'tmp-perf-react-entry.mjs'
writeFileSync(
  perfReactEntry,
  "import { WebVitalsBeacon, reportWebVitals } from './packages/perf-react/dist/index.js'; globalThis.x = [WebVitalsBeacon, reportWebVitals];",
)

const perfReactResult = await build({
  entryPoints: [perfReactEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['react', 'web-vitals'],
})
rmSync(perfReactEntry)

const perfReactOut = perfReactResult.outputFiles[0].text
const perfReactBytes = Buffer.byteLength(perfReactOut, 'utf8')
for (const token of ['@openprim/query-react', '@openprim/ui-primitives']) {
  if (perfReactOut.includes(token)) {
    console.error(`HEADLESS FAIL: perf-react bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (perfReactBytes > 8 * 1024) {
  console.error(`HEADLESS FAIL: perf-react bundle too large (${perfReactBytes} bytes)`)
  process.exit(1)
}
console.log(`HEADLESS PASS: perf-react ${perfReactBytes} bytes, no query/ui deps`)

// @openprim/cache/kv — keeps @cloudflare/workers-types external
const cacheKvEntry = 'tmp-cache-kv-entry.mjs'
writeFileSync(
  cacheKvEntry,
  "import { createKvBackend } from '@openprim/cache/kv'; globalThis.x = createKvBackend;",
)

const cacheKvResult = await build({
  entryPoints: [cacheKvEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['@cloudflare/workers-types'],
})
rmSync(cacheKvEntry)

const cacheKvOut = cacheKvResult.outputFiles[0].text
const cacheKvBytes = Buffer.byteLength(cacheKvOut, 'utf8')
if (!cacheKvOut.includes('createKvBackend')) {
  console.error('TREE-SHAKE FAIL: cache/kv bundle missing createKvBackend')
  process.exit(1)
}
if (cacheKvOut.includes('ioredis')) {
  console.error('TREE-SHAKE FAIL: cache/kv bundle contains ioredis')
  process.exit(1)
}
if (cacheKvOut.includes('DurableObject') || cacheKvOut.includes('cloudflare:workers')) {
  console.error('TREE-SHAKE FAIL: cache/kv bundle inlined CF Workers runtime')
  process.exit(1)
}
// Size ceiling — the real adapter is a ~20-line binding wrapper (<1 KB). A blown
// ceiling means a runtime dep got inlined (peer not externalized) even when the
// token checks above miss it (renamed/path-resolved markers don't survive bundling).
if (cacheKvBytes > 4 * 1024) {
  console.error(`TREE-SHAKE FAIL: cache/kv bundle too large (${cacheKvBytes} bytes) — a runtime dep likely inlined`)
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: cache/kv ${cacheKvBytes} bytes, kv adapter only; no ioredis or CF runtime inlined`)

// @openprim/cache/redis — keeps ioredis external
const cacheRedisEntry = 'tmp-cache-redis-entry.mjs'
writeFileSync(
  cacheRedisEntry,
  "import { createRedisBackend } from '@openprim/cache/redis'; globalThis.x = createRedisBackend;",
)

const cacheRedisResult = await build({
  entryPoints: [cacheRedisEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['ioredis'],
})
rmSync(cacheRedisEntry)

const cacheRedisOut = cacheRedisResult.outputFiles[0].text
const cacheRedisBytes = Buffer.byteLength(cacheRedisOut, 'utf8')
if (!cacheRedisOut.includes('createRedisBackend')) {
  console.error('TREE-SHAKE FAIL: cache/redis bundle missing createRedisBackend')
  process.exit(1)
}
if (cacheRedisOut.includes('@cloudflare/workers-types') || cacheRedisOut.includes('cloudflare:workers')) {
  console.error('TREE-SHAKE FAIL: cache/redis bundle contains @cloudflare/workers-types')
  process.exit(1)
}
if (cacheRedisOut.includes('Redis.prototype') || cacheRedisOut.includes('ioredis/built')) {
  console.error('TREE-SHAKE FAIL: cache/redis bundle inlined ioredis runtime')
  process.exit(1)
}
// Size ceiling — the real adapter is a ~20-line binding wrapper (<1 KB). A blown
// ceiling means a runtime dep got inlined (peer not externalized) even when the
// token checks above miss it (renamed/path-resolved markers don't survive bundling).
if (cacheRedisBytes > 4 * 1024) {
  console.error(`TREE-SHAKE FAIL: cache/redis bundle too large (${cacheRedisBytes} bytes) — a runtime dep likely inlined`)
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: cache/redis ${cacheRedisBytes} bytes, redis adapter only; no CF types or ioredis runtime inlined`)

// @openprim/mail core — zero ESP SDK deps (no resend/postmark/@aws-sdk/*)
const mailEntry = 'tmp-mail-entry.mjs'
writeFileSync(
  mailEntry,
  "import { createMail, validateMessage, render } from '@openprim/mail'; globalThis.x = [createMail, validateMessage, render];",
)

const mailResult = await build({
  entryPoints: [mailEntry],
  bundle: true,
  write: false,
  metafile: true,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(mailEntry)

const mailOut = mailResult.outputFiles[0].text
const mailBytes = Buffer.byteLength(mailOut, 'utf8')
// The parser ships inside util's built template file.
const mailIncludesParser = Object.values(mailResult.metafile.outputs).some(({ inputs }) =>
  Object.entries(inputs).some(([input, { bytesInOutput }]) =>
    bytesInOutput > 0 && /\/(?:parse5|entities)\/|\/util\/dist\/template\.js$/.test(input)),
)
if (mailIncludesParser) {
  console.error('TREE-SHAKE FAIL: mail plain-text bundle imports the HTML parser')
  process.exit(1)
}
const mailForbidden = ['resend', 'postmark', '@aws-sdk/']
for (const token of mailForbidden) {
  if (mailOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: mail core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (mailBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: mail core bundle too large (${mailBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: mail core bundle ${mailBytes} bytes, no ESP SDKs`)

// @openprim/auth core — zero runtime deps
const authCoreEntry = 'tmp-auth-core-entry.mjs'
writeFileSync(
  authCoreEntry,
  "import { createAuth, getSession, hasPermission } from '@openprim/auth'; globalThis.x = [createAuth, getSession, hasPermission];",
)

const authCoreResult = await build({
  entryPoints: [authCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(authCoreEntry)

const authCoreOut = authCoreResult.outputFiles[0].text
const authCoreBytes = Buffer.byteLength(authCoreOut, 'utf8')
const authCoreForbidden = ['@openprim/util', '@openprim/db', 'better-auth', 'jose', 'drizzle-orm']
for (const token of authCoreForbidden) {
  if (authCoreOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: auth core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (authCoreBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: auth core bundle too large (${authCoreBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: auth core bundle ${authCoreBytes} bytes, no util/db/jose/better-auth`)

// @openprim/auth/engine-custom — no jose / better-auth
const authCustomEntry = 'tmp-auth-custom-entry.mjs'
writeFileSync(
  authCustomEntry,
  "import { createCustomEngine, signSession } from '@openprim/auth/engine-custom'; globalThis.x = [createCustomEngine, signSession];",
)

const authCustomResult = await build({
  entryPoints: [authCustomEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(authCustomEntry)

const authCustomOut = authCustomResult.outputFiles[0].text
for (const token of ['jose', 'better-auth']) {
  if (authCustomOut.includes(token)) {
    console.error(`ZERO-CRYPTO-DEP FAIL: engine-custom bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-CRYPTO-DEP PASS: engine-custom excludes jose and better-auth')

// @openprim/tenancy core — no concrete adapter code unless subpath imported
const tenancyCoreEntry = 'tmp-tenancy-core-entry.mjs'
writeFileSync(
  tenancyCoreEntry,
  "import { createTenancy, createMemoryTenancyStore } from '@openprim/tenancy'; globalThis.x = [createTenancy, createMemoryTenancyStore];",
)

const tenancyCoreResult = await build({
  entryPoints: [tenancyCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(tenancyCoreEntry)

const tenancyCoreOut = tenancyCoreResult.outputFiles[0].text
const tenancyForbidden = [
  'tenancy_roles',
  'tenancy_permissions',
  'createFkIsolation',
  'createTriadRbac',
  'createFlatRbac',
  'runInTenant',
  'tenantPolicyDDL',
]
for (const token of tenancyForbidden) {
  if (tenancyCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: tenancy core bundle contains adapter token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: tenancy core excludes rbac/isolation adapter code')

// @openprim/tenancy/isolation-rls — bundles runInTenant without rbac-triad
const tenancyRlsEntry = 'tmp-tenancy-rls-entry.mjs'
writeFileSync(
  tenancyRlsEntry,
  "import { runInTenant, tenantPolicyDDL } from '@openprim/tenancy/isolation-rls'; globalThis.x = [runInTenant, tenantPolicyDDL];",
)

const tenancyRlsResult = await build({
  entryPoints: [tenancyRlsEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(tenancyRlsEntry)

const tenancyRlsOut = tenancyRlsResult.outputFiles[0].text
for (const token of ['createTriadRbac', 'createFkIsolation', 'createFlatRbac']) {
  if (tenancyRlsOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: isolation-rls bundle contains adapter token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: isolation-rls excludes other tenancy adapters')

// @openprim/ledger core — no vesting/lifetime/balance-after unless subpath imported
const ledgerCoreEntry = 'tmp-ledger-core-entry.mjs'
writeFileSync(
  ledgerCoreEntry,
  "import { appendEntry, debit, debitWithRead, getBalance } from '@openprim/ledger'; globalThis.x = [appendEntry, debit, debitWithRead, getBalance];",
)

const ledgerCoreResult = await build({
  entryPoints: [ledgerCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(ledgerCoreEntry)

const ledgerCoreOut = ledgerCoreResult.outputFiles[0].text
const ledgerForbidden = ['vesting', 'lifetime', 'balance-after', 'pendingAgorot', 'maturedAgorot']
for (const token of ledgerForbidden) {
  if (ledgerCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: ledger core bundle contains opt-in capability token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: ledger core excludes vesting/lifetime/balance-after subpaths')

// @openprim/tax/rates-table — no provider SDK (no Stripe)
const taxEntry = 'tmp-tax-entry.mjs'
writeFileSync(
  taxEntry,
  "import { resolveVatRate, applyVat, extractVat, IL_VAT_SCHEDULE } from '@openprim/tax/rates-table'; globalThis.x = [resolveVatRate, applyVat, extractVat, IL_VAT_SCHEDULE];",
)

const taxResult = await build({
  entryPoints: [taxEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(taxEntry)

const taxOut = taxResult.outputFiles[0].text
const taxForbidden = ['stripe', '@stripe/']
for (const token of taxForbidden) {
  if (taxOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: tax/rates-table bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-DEP PASS: tax/rates-table excludes Stripe/provider SDKs')

// @openprim/helpdesk core — no jobs scheduler dep (host wiring only)
const helpdeskCoreEntry = 'tmp-helpdesk-core-entry.mjs'
writeFileSync(
  helpdeskCoreEntry,
  "import { postMessage, listMessages, appendTransition, isValidTransition, computeDue, isBreached } from '@openprim/helpdesk'; globalThis.x = [postMessage, listMessages, appendTransition, isValidTransition, computeDue, isBreached];",
)

const helpdeskCoreResult = await build({
  entryPoints: [helpdeskCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(helpdeskCoreEntry)

const helpdeskCoreOut = helpdeskCoreResult.outputFiles[0].text
const helpdeskForbidden = ['@openprim/jobs', 'dispatch(', 'registerHandler']
for (const token of helpdeskForbidden) {
  if (helpdeskCoreOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: helpdesk core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-DEP PASS: helpdesk core excludes jobs scheduler wiring')

// @openprim/notifications core — no channel subpath code (mail/webpush adapters)
const notificationsCoreEntry = 'tmp-notifications-core-entry.mjs'
writeFileSync(
  notificationsCoreEntry,
  "import { notify, render, deriveDedupKey } from '@openprim/notifications'; globalThis.x = [notify, render, deriveDedupKey];",
)

const notificationsCoreResult = await build({
  entryPoints: [notificationsCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(notificationsCoreEntry)

const notificationsCoreOut = notificationsCoreResult.outputFiles[0].text
const notificationsForbidden = [
  'createEmailChannel',
  'createWebPushChannel',
  'encryptWebPushPayload',
  'MailProviderError',
  '@openprim/mail',
  'Content-Encoding',
  'aes128gcm',
]
for (const token of notificationsForbidden) {
  if (notificationsCoreOut.includes(token)) {
    console.error(
      `TREE-SHAKE FAIL: notifications core bundle contains channel token: ${token}`,
    )
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: notifications core excludes channel code')

// @openprim/uploads/magic-bytes — must NOT pull aws4fetch (presign adapter isolation)
const uploadsMagicEntry = 'tmp-uploads-magic-entry.mjs'
writeFileSync(
  uploadsMagicEntry,
  "import { detectMimeFromMagicBytes } from '@openprim/uploads/magic-bytes'; globalThis.x = detectMimeFromMagicBytes;",
)

const uploadsMagicResult = await build({
  entryPoints: [uploadsMagicEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(uploadsMagicEntry)

const uploadsMagicOut = uploadsMagicResult.outputFiles[0].text
if (uploadsMagicOut.includes('aws4fetch') || uploadsMagicOut.includes('AwsClient')) {
  console.error('TREE-SHAKE FAIL: magic-bytes bundle contains aws4fetch presign adapter code')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: uploads magic-bytes excludes aws4fetch')

// @openprim/search core — peer db stays external; util sanitizer may bundle
const searchEntry = 'tmp-search-entry.mjs'
writeFileSync(
  searchEntry,
  "import { searchEntities } from '@openprim/search'; globalThis.x = searchEntities;",
)

const searchResult = await build({
  entryPoints: [searchEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(searchEntry)

const searchOut = searchResult.outputFiles[0].text
const searchForbidden = ['drizzle-orm', '@openprim/db', '@neondatabase/']
for (const token of searchForbidden) {
  if (searchOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: search core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-DEP PASS: search core excludes db/drizzle peers')

// @openprim/seo/jsonld — must NOT pull sitemap/gate/canonical/hreflang/robots leaves
const seoJsonLdEntry = 'tmp-seo-jsonld-entry.mjs'
writeFileSync(
  seoJsonLdEntry,
  "import { serializeJsonLd } from '@openprim/seo/jsonld'; globalThis.x = serializeJsonLd;",
)

const seoJsonLdResult = await build({
  entryPoints: [seoJsonLdEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(seoJsonLdEntry)

const seoJsonLdOut = seoJsonLdResult.outputFiles[0].text
const seoLeafTokens = [
  'renderSitemapIndex',
  'renderUrlSet',
  'isIndexable',
  'robotsValue',
  'getCanonicalOrigin',
  'buildHrefLangs',
  'buildRobotsTxt',
]
for (const token of seoLeafTokens) {
  if (seoJsonLdOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: seo/jsonld bundle contains other leaf token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: seo/jsonld excludes other seo leaves')

// @openprim/ai core — must NOT pull openai-compat or anthropic adapter wire code
const aiCoreEntry = 'tmp-ai-core-entry.mjs'
writeFileSync(
  aiCoreEntry,
  "import { executeWithFallback, getAdapter, RateLimitError } from '@openprim/ai'; globalThis.x = [executeWithFallback, getAdapter, RateLimitError];",
)

const aiCoreResult = await build({
  entryPoints: [aiCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(aiCoreEntry)

const aiCoreOut = aiCoreResult.outputFiles[0].text
const aiAdapterTokens = [
  'makeSystemOneEvaluationAdapter',
  '/v1/systemone',
  'cloudflare-rest',
  'makeVercelEvaluationAdapter',
  'ai-gateway.vercel.sh',
  'makeOpenAiCompatAdapter',
  'makeAnthropicAdapter',
  'makeGoogleAdapter',
  'makeMockAdapter',
  'registerGoogleAdapter',
  'GoogleGenAI',
  '@google/genai',
  'chat/completions',
  '/messages',
  'anthropic-version',
  'image_url',
  'computeCost',
]
for (const token of aiAdapterTokens) {
  if (aiCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: ai core bundle contains adapter token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: ai core excludes openai-compat and anthropic adapter code')

// @openprim/ai/openai-compat — must NOT pull anthropic adapter
const aiOpenAiEntry = 'tmp-ai-openai-entry.mjs'
writeFileSync(
  aiOpenAiEntry,
  "import { makeOpenAiCompatAdapter } from '@openprim/ai/openai-compat'; globalThis.x = makeOpenAiCompatAdapter;",
)

const aiOpenAiResult = await build({
  entryPoints: [aiOpenAiEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(aiOpenAiEntry)

const aiOpenAiOut = aiOpenAiResult.outputFiles[0].text
const anthropicOnlyTokens = ['makeAnthropicAdapter', 'anthropic-version', 'extractAnthropicSystem']
for (const token of anthropicOnlyTokens) {
  if (aiOpenAiOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: ai/openai-compat bundle contains anthropic token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: ai/openai-compat excludes anthropic adapter code')

// @openprim/ai/anthropic — must NOT pull openai-compat adapter
const aiAnthropicEntry = 'tmp-ai-anthropic-entry.mjs'
writeFileSync(
  aiAnthropicEntry,
  "import { makeAnthropicAdapter } from '@openprim/ai/anthropic'; globalThis.x = makeAnthropicAdapter;",
)

const aiAnthropicResult = await build({
  entryPoints: [aiAnthropicEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(aiAnthropicEntry)

const aiAnthropicOut = aiAnthropicResult.outputFiles[0].text
const openAiOnlyTokens = ['makeOpenAiCompatAdapter', 'chat/completions', 'image_url']
for (const token of openAiOnlyTokens) {
  if (aiAnthropicOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: ai/anthropic bundle contains openai-compat token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: ai/anthropic excludes openai-compat adapter code')

// @openprim/ai/pricing — must NOT pull provider SDKs
const aiPricingEntry = 'tmp-ai-pricing-entry.mjs'
writeFileSync(
  aiPricingEntry,
  "import { computeCost } from '@openprim/ai/pricing'; globalThis.x = computeCost;",
)

const aiPricingResult = await build({
  entryPoints: [aiPricingEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(aiPricingEntry)

const aiPricingOut = aiPricingResult.outputFiles[0].text
const aiPricingForbidden = ['@google/genai', 'makeGoogleAdapter', 'makeOpenAiCompatAdapter', 'makeAnthropicAdapter']
for (const token of aiPricingForbidden) {
  if (aiPricingOut.includes(token)) {
    console.error(`ZERO-SDK FAIL: ai/pricing bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-SDK PASS: ai/pricing excludes provider SDKs and adapters')

// @openprim/ai/google — loads only when /google imported; must NOT pull other adapters
const aiGoogleEntry = 'tmp-ai-google-entry.mjs'
writeFileSync(
  aiGoogleEntry,
  "import { makeGoogleAdapter } from '@openprim/ai/google'; globalThis.x = makeGoogleAdapter;",
)

const aiGoogleResult = await build({
  entryPoints: [aiGoogleEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  metafile: true,
})
rmSync(aiGoogleEntry)

const aiGoogleOut = aiGoogleResult.outputFiles[0].text
assertGoogleSdkFreeBundle(aiGoogleOut, aiGoogleResult.metafile)
console.log('TREE-SHAKE PASS: ai/google carries only native HTTP transport; no Google SDK import or bundled code')

// @openprim/realtime barrel — type-only; must NOT pull /server Workers code
const realtimeBarrelEntry = 'tmp-realtime-barrel-entry.mjs'
writeFileSync(realtimeBarrelEntry, "import '@openprim/realtime'; globalThis.x = undefined;")

const realtimeBarrelResult = await build({
  entryPoints: [realtimeBarrelEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(realtimeBarrelEntry)

const realtimeBarrelOut = realtimeBarrelResult.outputFiles[0].text
const serverLeakTokens = [
  'broadcastFrame',
  'publishEvent',
  'getWebSockets',
  'acceptWebSocket',
  'makeQueueConsumer',
  'verifyInternalSecret',
  'computeOffline',
]
for (const token of serverLeakTokens) {
  if (realtimeBarrelOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: realtime barrel bundle contains /server token: ${token}`)
    process.exit(1)
  }
}
const realtimeBarrelBytes = Buffer.byteLength(realtimeBarrelOut, 'utf8')
if (realtimeBarrelBytes > 512) {
  console.error(`TREE-SHAKE FAIL: realtime barrel bundle too large (${realtimeBarrelBytes} bytes)`)
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: realtime barrel ${realtimeBarrelBytes} bytes, no /server code`)

// @openprim/realtime/server — no npm runtime deps (ambient Workers types erased)
const realtimeServerEntry = 'tmp-realtime-server-entry.mjs'
writeFileSync(
  realtimeServerEntry,
  "import { broadcastFrame, publishEvent, verifyInternalSecret } from '@openprim/realtime/server'; globalThis.x = [broadcastFrame, publishEvent, verifyInternalSecret];",
)

const realtimeServerResult = await build({
  entryPoints: [realtimeServerEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(realtimeServerEntry)

const realtimeServerOut = realtimeServerResult.outputFiles[0].text
const realtimeServerForbidden = ['@cloudflare/', '@openprim/util', 'drizzle-orm', 'zod']
for (const token of realtimeServerForbidden) {
  if (realtimeServerOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: realtime/server bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('ZERO-DEP PASS: realtime/server excludes CF/types peers and util')

// @openprim/billing core — must NOT pull the stripe SDK (adapters load only via subpath)
const billingCoreEntry = 'tmp-billing-core-entry.mjs'
writeFileSync(
  billingCoreEntry,
  "import { settleCharge, refundCharge, ingestWebhook, confirmSettlement, confirmRefund } from '@openprim/billing'; globalThis.x = [settleCharge, refundCharge, ingestWebhook, confirmSettlement, confirmRefund];",
)

const billingCoreResult = await build({
  entryPoints: [billingCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(billingCoreEntry)

const billingCoreOut = billingCoreResult.outputFiles[0].text
const billingCoreBytes = Buffer.byteLength(billingCoreOut)
// `StripeResource`/`stripe-node` are stripe-SDK-internal markers (never in billing's own source);
// the size ceiling is a second backstop — the SDK is hundreds of KB, core is a few.
const stripeSdkTokens = ['StripeResource', 'stripe-node']
for (const token of stripeSdkTokens) {
  if (billingCoreOut.includes(token)) {
    console.error(`ZERO-SDK FAIL: billing core bundle contains stripe SDK token: ${token}`)
    process.exit(1)
  }
}
if (billingCoreBytes > 60_000) {
  console.error(
    `ZERO-SDK FAIL: billing core bundle too large (${billingCoreBytes} bytes) — stripe SDK likely leaked`,
  )
  process.exit(1)
}
console.log(
  `ZERO-SDK PASS: billing core ${billingCoreBytes} bytes, no stripe SDK (adapters load only via subpath)`,
)

// @openprim/billing/store-db — runs on Workers, and only this path knows a database
const billingStoreEntry = 'tmp-billing-store-entry.mjs'
writeFileSync(billingStoreEntry, "import { dbIntents, dbWebhookEvents } from '@openprim/billing/store-db'; globalThis.x = [dbIntents, dbWebhookEvents];")
const billingStoreOut = (await build({
  entryPoints: [billingStoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', 'drizzle-orm/*'],
})).outputFiles[0].text
rmSync(billingStoreEntry)
if (!billingStoreOut.includes('charge_intents') || billingStoreOut.includes('node:') || billingStoreOut.length > 20_000) {
  console.error(`WORKERS-SAFE FAIL: billing/store-db bundle (${billingStoreOut.length} bytes) has a Node builtin or lost its tables`)
  process.exit(1)
}
if (billingCoreOut.includes('charge_intents')) {
  console.error('ZERO-DEP FAIL: billing core bundle contains the tables of billing/store-db')
  process.exit(1)
}
console.log(`WORKERS-SAFE PASS: billing/store-db ${billingStoreOut.length} bytes without drizzle-orm`)

// @openprim/billing/stripe — bundles the injected SDK (expected; external here) but NOT the sumit adapter
const billingStripeEntry = 'tmp-billing-stripe-entry.mjs'
writeFileSync(
  billingStripeEntry,
  "import { stripe } from '@openprim/billing/stripe'; globalThis.x = stripe;",
)

const billingStripeResult = await build({
  entryPoints: [billingStripeEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['stripe'],
})
rmSync(billingStripeEntry)

const billingStripeOut = billingStripeResult.outputFiles[0].text
const sumitMarkers = ['x-webhook-secret', 'SingleUseToken']
for (const token of sumitMarkers) {
  if (billingStripeOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: billing/stripe bundle contains sumit adapter token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: billing/stripe excludes the sumit adapter')

// Holds have paths of their own, so a plain payment does not load them.
const billingPlainEntry = 'tmp-billing-plain-entry.mjs'
writeFileSync(
  billingPlainEntry,
  "import { stripe } from '@openprim/billing/stripe'; import { PaypalProvider } from '@openprim/billing/paypal'; globalThis.x = [stripe, PaypalProvider];",
)
const billingPlainResult = await build({
  entryPoints: [billingPlainEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['stripe'],
})
rmSync(billingPlainEntry)
if (billingPlainResult.outputFiles[0].text.includes('HOLD_UNAVAILABLE')) {
  console.error('TREE-SHAKE FAIL: the bundle of a plain payment contains the holds')
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: billing/stripe and billing/paypal exclude the holds (${billingPlainResult.outputFiles[0].text.length} bytes)`)

// @openprim/marketing — adapters load ONLY via subpath; core drags in neither, and the
// two adapters never pull each other. `api.brevo.com` marks the ESP wire; `MailValidationError`
// (a @openprim/mail class) marks the self-managed mail composition.
async function marketingBundle(label, code) {
  const f = `tmp-marketing-${label}-entry.mjs`
  writeFileSync(f, code)
  const r = await build({
    entryPoints: [f],
    bundle: true,
    write: false,
    format: 'esm',
    logLevel: 'silent',
  })
  rmSync(f)
  return r.outputFiles[0].text
}

const marketingCoreOut = await marketingBundle(
  'core',
  "import { validatePreSendLegalGate, getAdapter } from '@openprim/marketing'; globalThis.x = [validatePreSendLegalGate, getAdapter];",
)
if (marketingCoreOut.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing core bundle pulled the brevo ESP adapter wire')
  process.exit(1)
}
if (marketingCoreOut.includes('MailValidationError')) {
  console.error('TREE-SHAKE FAIL: marketing core bundle pulled the self-managed mail composition')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: marketing core excludes both adapters (no brevo wire, no mail)')

const marketingSelfManagedOut = await marketingBundle(
  'self-managed',
  "import { makeSelfManagedAdapter } from '@openprim/marketing/self-managed'; globalThis.x = makeSelfManagedAdapter;",
)
if (!marketingSelfManagedOut.includes('MailValidationError')) {
  console.error('TREE-SHAKE FAIL: marketing self-managed bundle did NOT compose @openprim/mail')
  process.exit(1)
}
if (marketingSelfManagedOut.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing self-managed bundle dragged in the brevo ESP adapter')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: marketing self-managed composes mail, excludes the brevo adapter')

const marketingBrevoOut = await marketingBundle(
  'brevo',
  "import { makeBrevoAdapter } from '@openprim/marketing/brevo'; globalThis.x = makeBrevoAdapter;",
)
if (!marketingBrevoOut.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing brevo bundle is missing its own ESP wire')
  process.exit(1)
}
if (marketingBrevoOut.includes('MailValidationError')) {
  console.error('TREE-SHAKE FAIL: marketing brevo bundle pulled @openprim/mail (it uses fetch)')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: marketing brevo carries the ESP wire (fetch), excludes mail')

// @openprim/ui-tokens/theme-engine — zero runtime deps, browser-safe
const uiTokensThemeEngineEntry = 'tmp-ui-tokens-theme-engine-entry.mjs'
writeFileSync(
  uiTokensThemeEngineEntry,
  "import { validatePaletteSet, validateContrast, resolveActiveTheme, themeToCss } from '@openprim/ui-tokens/theme-engine'; globalThis.x = [validatePaletteSet, validateContrast, resolveActiveTheme, themeToCss];",
)

const uiTokensThemeEngineResult = await build({
  entryPoints: [uiTokensThemeEngineEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(uiTokensThemeEngineEntry)

const uiTokensThemeEngineOut = uiTokensThemeEngineResult.outputFiles[0].text
const uiTokensThemeEngineBytes = Buffer.byteLength(uiTokensThemeEngineOut, 'utf8')
const uiTokensThemeEngineForbidden = ['node:fs', 'node:path', 'node:crypto', 'jsdom', 'tailwindcss']
for (const token of uiTokensThemeEngineForbidden) {
  if (uiTokensThemeEngineOut.includes(token)) {
    console.error(`ZERO-DEP FAIL: ui-tokens/theme-engine bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (uiTokensThemeEngineBytes > 64 * 1024) {
  console.error(`ZERO-DEP FAIL: ui-tokens/theme-engine bundle too large (${uiTokensThemeEngineBytes} bytes)`)
  process.exit(1)
}
console.log(`ZERO-DEP PASS: ui-tokens/theme-engine bundle ${uiTokensThemeEngineBytes} bytes, no Node builtins or runtime deps`)

// @openprim/forms `.` — define/validate is import-light: must NOT pull drizzle-orm or the db contract
const formsCoreEntry = 'tmp-forms-core-entry.mjs'
writeFileSync(
  formsCoreEntry,
  "import { defineForm, validateSubmission } from '@openprim/forms'; globalThis.x = [defineForm, validateSubmission];",
)

const formsCoreResult = await build({
  entryPoints: [formsCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(formsCoreEntry)

const formsCoreOut = formsCoreResult.outputFiles[0].text
for (const token of ['drizzle-orm', '@openprim/db', 'pg-core']) {
  if (formsCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: forms core (.) bundle contains db token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: forms core (define/validate) excludes drizzle/db')

// @openprim/forms/antispam — honeypot + HMAC time-trap: edge-safe, must NOT pull drizzle/db
const formsAntispamEntry = 'tmp-forms-antispam-entry.mjs'
writeFileSync(
  formsAntispamEntry,
  "import { checkAntiSpam, issueRenderToken, verifyRenderToken } from '@openprim/forms/antispam'; globalThis.x = [checkAntiSpam, issueRenderToken, verifyRenderToken];",
)

const formsAntispamResult = await build({
  entryPoints: [formsAntispamEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(formsAntispamEntry)

const formsAntispamOut = formsAntispamResult.outputFiles[0].text
for (const token of ['drizzle-orm', '@openprim/db', 'pg-core']) {
  if (formsAntispamOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: forms/antispam bundle contains db token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: forms/antispam excludes drizzle/db')


// @openprim/util ROOT — errorCopy is pure data; the root must stay import-light (no crypto/password leakage).
const utilRootEntry = 'tmp-util-root-entry.mjs'
writeFileSync(
  utilRootEntry,
  "import { errorCopy } from '@openprim/util'; globalThis.x = errorCopy(404);",
)
const utilRootResult = await build({
  entryPoints: [utilRootEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(utilRootEntry)
const utilRootOut = utilRootResult.outputFiles[0].text
for (const token of ['pbkdf2', 'subtle.encrypt', 'AES-GCM']) {
  if (utilRootOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: util root (errorCopy) pulled a heavy subpath token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: util root (errorCopy) stays import-light — no crypto/password leakage')


// @openprim/cache/health — a probe over the CacheBackend interface only; must NOT pull a backend SDK.
const cacheHealthEntry = 'tmp-cache-health-entry.mjs'
writeFileSync(
  cacheHealthEntry,
  "import { healthCheck } from '@openprim/cache/health'; globalThis.x = healthCheck;",
)
const cacheHealthResult = await build({
  entryPoints: [cacheHealthEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['ioredis'],
})
rmSync(cacheHealthEntry)
const cacheHealthOut = cacheHealthResult.outputFiles[0].text
for (const token of ['ioredis', 'Redis(', 'createClient']) {
  if (cacheHealthOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: cache/health pulled a backend SDK token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: cache/health stays backend-agnostic — no redis SDK')

// @openprim/cache/shared: works on the CacheBackend and RefreshLock ports only; must NOT pull an adapter or its SDK.
const cacheSharedResult = await build({
  stdin: {
    contents: "import { createSharedCache } from '@openprim/cache/shared'; globalThis.x = createSharedCache;",
    resolveDir: process.cwd(), sourcefile: 'cache-shared-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
})
const cacheSharedOut = cacheSharedResult.outputFiles[0].text
for (const token of [...cacheCoreForbidden, 'createRedisRefreshLock', 'createMemoryRefreshLock', 'redis.call']) {
  if (cacheSharedOut.includes(token)) throw new Error(`TREE-SHAKE FAIL: cache/shared pulled an adapter token: ${token}`)
}
console.log(`TREE-SHAKE PASS: cache/shared ${Buffer.byteLength(cacheSharedOut, 'utf8')} bytes, no lock or backend adapter`)

// @openprim/cache/edge: works on the EdgeStore port only; must NOT pull a store or name a platform.
const cacheEdgeResult = await build({
  stdin: {
    contents: "import { createEdgeCache } from '@openprim/cache/edge'; globalThis.x = createEdgeCache;",
    resolveDir: process.cwd(), sourcefile: 'cache-edge-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
})
const cacheEdgeOut = cacheEdgeResult.outputFiles[0].text
for (const token of [...cacheCoreForbidden, 'createMemoryEdgeStore', 'cloudflareEdge', 'waitUntil']) {
  if (cacheEdgeOut.includes(token)) throw new Error(`TREE-SHAKE FAIL: cache/edge pulled a store token: ${token}`)
}
console.log(`TREE-SHAKE PASS: cache/edge ${Buffer.byteLength(cacheEdgeOut, 'utf8')} bytes, no store adapter`)

// @openprim/cache/snapshot: works on the SnapshotStore port only; must NOT pull a store or a provider's API.
const cacheSnapshotResult = await build({
  stdin: {
    contents: "import { createSnapshots } from '@openprim/cache/snapshot'; globalThis.x = createSnapshots;",
    resolveDir: process.cwd(), sourcefile: 'cache-snapshot-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
})
const cacheSnapshotOut = cacheSnapshotResult.outputFiles[0].text
for (const token of [...cacheCoreForbidden, 'cloudflare:', 'createDurableObjectSnapshotStore', 'createMemorySnapshotStore', '.transaction(']) {
  if (cacheSnapshotOut.includes(token)) throw new Error(`TREE-SHAKE FAIL: cache/snapshot pulled a store token: ${token}`)
}
console.log(`TREE-SHAKE PASS: cache/snapshot ${Buffer.byteLength(cacheSnapshotOut, 'utf8')} bytes, no store`)


// @openprim/db/health — a SELECT 1 probe; needs drizzle `sql` but NOT any concrete driver.
const dbHealthEntry = 'tmp-db-health-entry.mjs'
writeFileSync(
  dbHealthEntry,
  "import { healthCheck } from '@openprim/db/health'; globalThis.x = healthCheck;",
)
const dbHealthResult = await build({
  entryPoints: [dbHealthEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm'],
})
rmSync(dbHealthEntry)
const dbHealthOut = dbHealthResult.outputFiles[0].text
for (const token of ['@electric-sql/pglite', '@neondatabase/serverless', 'postgres-js', 'PGlite']) {
  if (dbHealthOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: db/health pulled a concrete driver token: ${token}`)
    process.exit(1)
  }
}
console.log('TREE-SHAKE PASS: db/health pulls drizzle sql only — no concrete driver')

// @openprim/commerce-catalog core — edge-safe; drizzle/db external; no Node builtins leaked
const catalogCoreEntry = 'tmp-commerce-catalog-core-entry.mjs'
writeFileSync(
  catalogCoreEntry,
  "import { upsertProduct, resolvePrice, pushSchema } from '@openprim/commerce-catalog'; globalThis.x = [upsertProduct, resolvePrice, pushSchema];",
)

const catalogCoreResult = await build({
  entryPoints: [catalogCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(catalogCoreEntry)

const catalogCoreOut = catalogCoreResult.outputFiles[0].text
const catalogCoreForbidden = [
  'node:fs',
  'node:path',
  'node:crypto',
  'node:buffer',
  'node:util',
  'node:stream',
  'node:os',
  'node:process',
]
for (const token of catalogCoreForbidden) {
  if (catalogCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-catalog core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
console.log('WORKERS-SAFE PASS: commerce-catalog core excludes Node builtins (drizzle/db externalized)')

// @openprim/commerce-cart core — zero-dep pure reducer; WORKERS-SAFE (no drizzle/db/Node builtins)
const cartCoreEntry = 'tmp-commerce-cart-core-entry.mjs'
writeFileSync(
  cartCoreEntry,
  "import { cartReduce, applyToCart, groupByVendor } from '@openprim/commerce-cart'; globalThis.x = [cartReduce, applyToCart, groupByVendor];",
)

const cartCoreResult = await build({
  entryPoints: [cartCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
})
rmSync(cartCoreEntry)

const cartCoreOut = cartCoreResult.outputFiles[0].text
const cartCoreBytes = Buffer.byteLength(cartCoreOut, 'utf8')
const cartCoreForbidden = [
  'node:fs',
  'node:path',
  'node:crypto',
  'node:buffer',
  'node:util',
  'node:stream',
  'node:os',
  'node:process',
  'drizzle-orm',
  '@openprim/db',
  '@openprim/commerce-catalog',
]
for (const token of cartCoreForbidden) {
  if (cartCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-cart core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (cartCoreBytes > 32 * 1024) {
  console.error(`ZERO-DEP FAIL: commerce-cart core bundle too large (${cartCoreBytes} bytes)`)
  process.exit(1)
}
console.log(`WORKERS-SAFE PASS: commerce-cart core ${cartCoreBytes} bytes, zero-dep pure reducer`)

// @openprim/commerce-cart/store-db — externalizes drizzle-orm + @openprim/db; no Node builtins
const cartStoreDbEntry = 'tmp-commerce-cart-store-db-entry.mjs'
writeFileSync(
  cartStoreDbEntry,
  "import { createDbCartStore, pushSchema } from '@openprim/commerce-cart/store-db'; globalThis.x = [createDbCartStore, pushSchema];",
)

const cartStoreDbResult = await build({
  entryPoints: [cartStoreDbEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(cartStoreDbEntry)

const cartStoreDbOut = cartStoreDbResult.outputFiles[0].text
const cartStoreDbForbidden = [
  'node:fs',
  'node:path',
  'node:crypto',
  'node:buffer',
  'node:util',
  'node:stream',
  'node:os',
  'node:process',
]
for (const token of cartStoreDbForbidden) {
  if (cartStoreDbOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-cart/store-db bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!cartStoreDbOut.includes('createDbCartStore')) {
  console.error('TREE-SHAKE FAIL: commerce-cart/store-db bundle missing createDbCartStore')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-cart/store-db externalizes drizzle/db, no Node builtins')

// @openprim/commerce-inventory core — externalizes drizzle-orm + @openprim/db; no Node builtins leaked
const inventoryCoreEntry = 'tmp-commerce-inventory-core-entry.mjs'
writeFileSync(
  inventoryCoreEntry,
  "import { setInventory, reserve, consume, getAvailability, pushSchema } from '@openprim/commerce-inventory'; globalThis.x = [setInventory, reserve, consume, getAvailability, pushSchema];",
)

const inventoryCoreResult = await build({
  entryPoints: [inventoryCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(inventoryCoreEntry)

const inventoryCoreOut = inventoryCoreResult.outputFiles[0].text
const inventoryCoreForbidden = [
  'node:fs',
  'node:path',
  'node:crypto',
  'node:buffer',
  'node:util',
  'node:stream',
  'node:os',
  'node:process',
]
for (const token of inventoryCoreForbidden) {
  if (inventoryCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-inventory core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!inventoryCoreOut.includes('setInventory')) {
  console.error('TREE-SHAKE FAIL: commerce-inventory core bundle missing setInventory')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-inventory core externalizes drizzle/db, no Node builtins')

// @openprim/commerce-orders core — externalizes drizzle-orm + @openprim/db + @openprim/billing; no Node builtins leaked
const ordersCoreEntry = 'tmp-commerce-orders-core-entry.mjs'
writeFileSync(
  ordersCoreEntry,
  "import { createOrder, claimForCharge, markPaid, pushSchema, getOrderById } from '@openprim/commerce-orders'; globalThis.x = [createOrder, claimForCharge, markPaid, pushSchema, getOrderById];",
)

const ordersCoreResult = await build({
  entryPoints: [ordersCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/billing'],
})
rmSync(ordersCoreEntry)

const ordersCoreOut = ordersCoreResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (ordersCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-orders core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!ordersCoreOut.includes('createOrder')) {
  console.error('TREE-SHAKE FAIL: commerce-orders core bundle missing createOrder')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-orders core externalizes drizzle/db/billing, no Node builtins')

// @openprim/commerce-orders/returns — externalizes drizzle-orm + @openprim/db + @openprim/billing; no Node builtins leaked
const ordersReturnsEntry = 'tmp-commerce-orders-returns-entry.mjs'
writeFileSync(
  ordersReturnsEntry,
  "import { executeRefund, reconcileStuckRefunds, decideReturn } from '@openprim/commerce-orders/returns'; globalThis.x = [executeRefund, reconcileStuckRefunds, decideReturn];",
)

const ordersReturnsResult = await build({
  entryPoints: [ordersReturnsEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/billing'],
})
rmSync(ordersReturnsEntry)

const ordersReturnsOut = ordersReturnsResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (ordersReturnsOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-orders/returns bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!ordersReturnsOut.includes('executeRefund')) {
  console.error('TREE-SHAKE FAIL: commerce-orders/returns bundle missing executeRefund')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-orders/returns externalizes drizzle/db/billing, no Node builtins')

// @openprim/commerce-promotions core — externalizes drizzle-orm + @openprim/db; no Node builtins leaked
const promotionsCoreEntry = 'tmp-commerce-promotions-core-entry.mjs'
writeFileSync(
  promotionsCoreEntry,
  "import { validatePromo, applyPromo, getPromoByCode, recordRedemption, pushSchema } from '@openprim/commerce-promotions'; globalThis.x = [validatePromo, applyPromo, getPromoByCode, recordRedemption, pushSchema];",
)

const promotionsCoreResult = await build({
  entryPoints: [promotionsCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(promotionsCoreEntry)

const promotionsCoreOut = promotionsCoreResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (promotionsCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-promotions core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!promotionsCoreOut.includes('validatePromo')) {
  console.error('TREE-SHAKE FAIL: commerce-promotions core bundle missing validatePromo')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-promotions core externalizes drizzle/db, no Node builtins')

// @openprim/commerce-fulfillment core — externalizes drizzle-orm + @openprim/db + @openprim/commerce-orders
const fulfillmentCoreEntry = 'tmp-commerce-fulfillment-core-entry.mjs'
writeFileSync(
  fulfillmentCoreEntry,
  "import { fulfillOrder, grantDigitalAccess, issueVoucher, createShipment, pushSchema } from '@openprim/commerce-fulfillment'; globalThis.x = [fulfillOrder, grantDigitalAccess, issueVoucher, createShipment, pushSchema];",
)

const fulfillmentCoreResult = await build({
  entryPoints: [fulfillmentCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/commerce-orders'],
})
rmSync(fulfillmentCoreEntry)

const fulfillmentCoreOut = fulfillmentCoreResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (fulfillmentCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-fulfillment core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!fulfillmentCoreOut.includes('fulfillOrder')) {
  console.error('TREE-SHAKE FAIL: commerce-fulfillment core bundle missing fulfillOrder')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-fulfillment core externalizes drizzle/db/commerce-orders, no Node builtins')

for (const [subpath, symbol] of [
  ['digital', 'grantDigitalAccess'],
  ['voucher', 'issueVoucher'],
  ['physical', 'createShipment'],
  ['testing', 'createMemoryStorageAdapter'],
]) {
  const entry = `tmp-commerce-fulfillment-${subpath}-entry.mjs`
  writeFileSync(
    entry,
    `import { ${symbol} } from '@openprim/commerce-fulfillment/${subpath}'; globalThis.x = ${symbol};`,
  )
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    logLevel: 'silent',
    external: ['drizzle-orm', '@openprim/db', '@openprim/commerce-orders'],
  })
  rmSync(entry)
  const out = result.outputFiles[0].text
  for (const token of inventoryCoreForbidden) {
    if (out.includes(token)) {
      console.error(`WORKERS-SAFE FAIL: commerce-fulfillment/${subpath} bundle contains Node builtin: ${token}`)
      process.exit(1)
    }
  }
  if (!out.includes(symbol)) {
    console.error(`TREE-SHAKE FAIL: commerce-fulfillment/${subpath} bundle missing ${symbol}`)
    process.exit(1)
  }
  console.log(`WORKERS-SAFE PASS: commerce-fulfillment/${subpath} bundles clean`)
}

// @openprim/commerce-reviews core — edge-safe; drizzle/db external; no Node builtins leaked
const reviewsCoreEntry = 'tmp-commerce-reviews-core-entry.mjs'
writeFileSync(
  reviewsCoreEntry,
  "import { submitReview, getRatingAggregate, moderateReview, replyToReview, listReviews, pushReviewsSchema } from '@openprim/commerce-reviews'; globalThis.x = [submitReview, getRatingAggregate, moderateReview, replyToReview, listReviews, pushReviewsSchema];",
)

const reviewsCoreResult = await build({
  entryPoints: [reviewsCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(reviewsCoreEntry)

const reviewsCoreOut = reviewsCoreResult.outputFiles[0].text
const reviewsCoreForbidden = [
  'node:fs',
  'node:path',
  'node:crypto',
  'node:buffer',
  'node:util',
  'node:stream',
  'node:os',
  'node:process',
]
for (const token of reviewsCoreForbidden) {
  if (reviewsCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-reviews core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
console.log('WORKERS-SAFE PASS: commerce-reviews core excludes Node builtins (drizzle/db externalized)')

// @openprim/commerce-checkout core — externalizes drizzle/db + commerce siblings + billing/tax; no Node builtins leaked
const checkoutCoreEntry = 'tmp-commerce-checkout-core-entry.mjs'
writeFileSync(
  checkoutCoreEntry,
  "import { validateCheckout, startCheckout, settleCheckout, buildChargeKey } from '@openprim/commerce-checkout'; globalThis.x = [validateCheckout, startCheckout, settleCheckout, buildChargeKey];",
)

const checkoutCoreResult = await build({
  entryPoints: [checkoutCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: [
    'drizzle-orm',
    '@openprim/db',
    '@openprim/billing',
    '@openprim/tax',
    '@openprim/commerce-orders',
    '@openprim/commerce-cart',
    '@openprim/commerce-catalog',
    '@openprim/commerce-fulfillment',
  ],
})
rmSync(checkoutCoreEntry)

const checkoutCoreOut = checkoutCoreResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (checkoutCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-checkout core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!checkoutCoreOut.includes('startCheckout')) {
  console.error('TREE-SHAKE FAIL: commerce-checkout core bundle missing startCheckout')
  process.exit(1)
}
if (checkoutCoreOut.includes('reconcileStuckCharges')) {
  console.error('TREE-SHAKE FAIL: commerce-checkout core bundle leaked reconcileStuckCharges')
  process.exit(1)
}
if (checkoutCoreOut.includes('checkout_payment')) {
  console.error('TREE-SHAKE FAIL: commerce-checkout core bundle contains the PayPal checkout')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-checkout core externalizes siblings/billing/tax, no Node builtins')

// @openprim/commerce-checkout/webhook — narrow settlement dispatch subpath
const checkoutWebhookEntry = 'tmp-commerce-checkout-webhook-entry.mjs'
writeFileSync(
  checkoutWebhookEntry,
  "import { makeSettlementDispatch } from '@openprim/commerce-checkout/webhook'; globalThis.x = makeSettlementDispatch;",
)

const checkoutWebhookResult = await build({
  entryPoints: [checkoutWebhookEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: [
    'drizzle-orm',
    '@openprim/db',
    '@openprim/billing',
    '@openprim/tax',
    '@openprim/commerce-orders',
    '@openprim/commerce-cart',
    '@openprim/commerce-catalog',
    '@openprim/commerce-fulfillment',
  ],
})
rmSync(checkoutWebhookEntry)

const checkoutWebhookOut = checkoutWebhookResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (checkoutWebhookOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-checkout/webhook bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!checkoutWebhookOut.includes('makeSettlementDispatch')) {
  console.error('TREE-SHAKE FAIL: commerce-checkout/webhook bundle missing makeSettlementDispatch')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-checkout/webhook bundles clean')

// @openprim/commerce-marketplace core — externalizes drizzle/db + commerce siblings; no Node builtins leaked
const marketplaceCoreEntry = 'tmp-commerce-marketplace-core-entry.mjs'
writeFileSync(
  marketplaceCoreEntry,
  "import { applyAsVendor, computeVendorSplits, createVendorProduct, getVendorOrders, pushSchema } from '@openprim/commerce-marketplace'; globalThis.x = [applyAsVendor, computeVendorSplits, createVendorProduct, getVendorOrders, pushSchema];",
)

const marketplaceCoreResult = await build({
  entryPoints: [marketplaceCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: [
    'drizzle-orm',
    '@openprim/db',
    '@openprim/commerce-orders',
    '@openprim/commerce-catalog',
  ],
})
rmSync(marketplaceCoreEntry)

const marketplaceCoreOut = marketplaceCoreResult.outputFiles[0].text
for (const token of inventoryCoreForbidden) {
  if (marketplaceCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: commerce-marketplace core bundle contains Node builtin: ${token}`)
    process.exit(1)
  }
}
if (!marketplaceCoreOut.includes('computeVendorSplits')) {
  console.error('TREE-SHAKE FAIL: commerce-marketplace core bundle missing computeVendorSplits')
  process.exit(1)
}
if (marketplaceCoreOut.includes('storeVendorCredential')) {
  console.error('TREE-SHAKE FAIL: commerce-marketplace core bundle leaked deferred storeVendorCredential')
  process.exit(1)
}
console.log('WORKERS-SAFE PASS: commerce-marketplace core externalizes drizzle/db/siblings, no Node builtins')

// @openprim/fields `.` — headless validation/registry: must NOT pull react or host SDKs
const fieldsCoreEntry = 'tmp-fields-core-entry.mjs'
writeFileSync(
  fieldsCoreEntry,
  "import { defineFieldGroup, validateValues, fieldsMigrationSql } from '@openprim/fields'; globalThis.x = [defineFieldGroup, validateValues, fieldsMigrationSql];",
)

const fieldsCoreResult = await build({
  entryPoints: [fieldsCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(fieldsCoreEntry)

const fieldsCoreOut = fieldsCoreResult.outputFiles[0].text
for (const token of ['react', 'react-dom', '@cloudflare/', 'cloudflare:']) {
  if (fieldsCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: fields core bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('WORKERS-SAFE PASS: fields core bundles without react/cloudflare imports')

// @openprim/content `.` — selected registry/route/headless consumers must remain
// Workers-safe and tree-shake staged import/export implementation when unused.
const contentCoreEntry = 'tmp-content-complete-entry.mjs'
writeFileSync(
  contentCoreEntry,
  "import { defineContentType, compileContentRoutes, generateContentSchema } from '@openprim/content'; globalThis.x = [defineContentType, compileContentRoutes, generateContentSchema];",
)
const contentCoreResult = await build({
  entryPoints: [contentCoreEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/search'],
})
rmSync(contentCoreEntry)
const contentCoreOut = contentCoreResult.outputFiles[0].text
const contentCoreBytes = Buffer.byteLength(contentCoreOut, 'utf8')
for (const token of ['node:fs', 'node:path', 'node:crypto', '@cloudflare/', 'cloudflare:']) {
  if (contentCoreOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: content complete bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
for (const token of ['content_import_journal', 'reversePublishedContentImport', 'parseContentImport']) {
  if (contentCoreOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: content complete bundle contains unused staged-import token: ${token}`)
    process.exit(1)
  }
}
if (contentCoreBytes > 160 * 1024) {
  console.error(`BUNDLE-LIMIT FAIL: selected content registry/route/headless bundle is ${contentCoreBytes} bytes`)
  process.exit(1)
}
console.log(`WORKERS-SAFE PASS: selected content complete bundle ${contentCoreBytes} bytes, staged import/export tree-shaken`)

// @openprim/fields selected registry/value/headless consumers must remain
// Workers-safe and exclude the staged import journal when it is not imported.
const fieldsCompleteEntry = 'tmp-fields-complete-entry.mjs'
writeFileSync(
  fieldsCompleteEntry,
  "import { createFieldTypeRegistry, validateFieldValue, generateFieldsHeadlessSchema } from '@openprim/fields'; globalThis.x = [createFieldTypeRegistry, validateFieldValue, generateFieldsHeadlessSchema];",
)
const fieldsCompleteResult = await build({
  entryPoints: [fieldsCompleteEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
rmSync(fieldsCompleteEntry)
const fieldsCompleteOut = fieldsCompleteResult.outputFiles[0].text
const fieldsCompleteBytes = Buffer.byteLength(fieldsCompleteOut, 'utf8')
for (const token of ['react', 'react-dom', 'node:fs', 'node:path', 'node:crypto', '@cloudflare/', 'cloudflare:']) {
  if (fieldsCompleteOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: fields complete bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
for (const token of ['startFieldsImport', 'resumeFieldsImport', 'publishFieldsImport', 'rollbackFieldsImport', 'reversePublishedFieldsImport', 'parseFieldsImport']) {
  if (fieldsCompleteOut.includes(token)) {
    console.error(`TREE-SHAKE FAIL: fields complete bundle contains unused staged-import token: ${token}`)
    process.exit(1)
  }
}
if (fieldsCompleteBytes > 180 * 1024) {
  console.error(`BUNDLE-LIMIT FAIL: selected fields registry/value/headless bundle is ${fieldsCompleteBytes} bytes`)
  process.exit(1)
}
console.log(`WORKERS-SAFE PASS: selected fields complete bundle ${fieldsCompleteBytes} bytes, staged import/export tree-shaken`)

// @openprim/fields-react — a focused consumer should pull React and the
// field package as peers, never host/Cloudflare/Node runtime code.
const fieldsReactEntry = 'tmp-fields-react-complete-entry.mjs'
writeFileSync(
  fieldsReactEntry,
  "import { CompleteFieldValuesEditor, createReactFieldSurfaceRegistry } from './packages/fields-react/dist/index.js'; globalThis.x = [CompleteFieldValuesEditor, createReactFieldSurfaceRegistry];",
)
const fieldsReactResult = await build({
  entryPoints: [fieldsReactEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['react', 'react-dom', '@openprim/fields'],
})
rmSync(fieldsReactEntry)
const fieldsReactOut = fieldsReactResult.outputFiles[0].text
const fieldsReactBytes = Buffer.byteLength(fieldsReactOut, 'utf8')
for (const token of ['node:fs', 'node:path', 'node:crypto', '@cloudflare/', 'cloudflare:']) {
  if (fieldsReactOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: fields-react complete bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
if (fieldsReactBytes > 140 * 1024) {
  console.error(`BUNDLE-LIMIT FAIL: selected fields-react bundle is ${fieldsReactBytes} bytes`)
  process.exit(1)
}
console.log(`WORKERS-SAFE PASS: selected fields-react complete bundle ${fieldsReactBytes} bytes`)

// @openprim/ui-primitives — a representative sample of generated subpaths
// must RESOLVE through the package `exports` map (exhaustive per-subpath symmetry +
// dist-existence is covered by `check:subpath-exports` in `verify`). esbuild honors
// `exports`; a missing/misnamed subpath fails with "Could not resolve", so a clean
// build IS the deep-import oracle.
// react / react-dom / ui-tokens / radix / cva are externalized (adopter-supplied).
const uiPrimEntry = 'tmp-ui-primitives-entry.mjs'
writeFileSync(
  uiPrimEntry,
  [
    "import { Breadcrumbs } from '@openprim/ui-primitives/Breadcrumbs'",
    "import { PalettePicker } from '@openprim/ui-primitives/PalettePicker'",
    "import { Button } from '@openprim/ui-primitives/Button'",
    "import { cn } from '@openprim/ui-primitives/cva'",
    'globalThis.x = [Breadcrumbs, PalettePicker, Button, cn]',
  ].join('\n'),
)
try {
  await build({
    entryPoints: [uiPrimEntry],
    bundle: true,
    write: false,
    format: 'esm',
    logLevel: 'silent',
    external: ['react', 'react-dom', '@openprim/ui-tokens', 'class-variance-authority', '@radix-ui/*', 'react-day-picker'],
  })
} catch (err) {
  rmSync(uiPrimEntry)
  console.error('DEEP-IMPORT FAIL: a ui-primitives subpath did not resolve through exports')
  console.error(String(err))
  process.exit(1)
} finally {
  rmSync(uiPrimEntry, { force: true })
}
console.log('DEEP-IMPORT PASS: ui-primitives Breadcrumbs/PalettePicker/Button/cva resolve via exports')

// @openprim/i18n-content `.` — headless EAV content store: must NOT pull react or host SDKs
const i18nContentEntry = 'tmp-i18n-content-entry.mjs'
writeFileSync(
  i18nContentEntry,
  "import { pushSchema, setTranslation, getTranslations, upsertLanguage } from '@openprim/i18n-content'; globalThis.x = [pushSchema, setTranslation, getTranslations, upsertLanguage];",
)

const i18nContentResult = await build({
  entryPoints: [i18nContentEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/i18n'],
})
rmSync(i18nContentEntry)

const i18nContentOut = i18nContentResult.outputFiles[0].text
for (const token of ['react', 'react-dom', '@cloudflare/', 'cloudflare:', 'node:']) {
  if (i18nContentOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: i18n-content bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('WORKERS-SAFE PASS: i18n-content bundles without react/cloudflare/node: imports')

// @openprim/i18n-translator `./worker` — jobs-coupled sweep: must NOT pull react or host SDKs
const i18nTranslatorWorkerEntry = 'tmp-i18n-translator-worker-entry.mjs'
writeFileSync(
  i18nTranslatorWorkerEntry,
  "import { createTranslationWorker } from '@openprim/i18n-translator/worker'; globalThis.x = [createTranslationWorker];",
)

const i18nTranslatorWorkerResult = await build({
  entryPoints: [i18nTranslatorWorkerEntry],
  bundle: true,
  write: false,
  format: 'esm',
  logLevel: 'silent',
  external: [
    'drizzle-orm',
    '@openprim/db',
    '@openprim/i18n-content',
    '@openprim/ai',
    '@openprim/jobs',
  ],
})
rmSync(i18nTranslatorWorkerEntry)

const i18nTranslatorWorkerOut = i18nTranslatorWorkerResult.outputFiles[0].text
for (const token of ['react', 'react-dom', '@cloudflare/', 'cloudflare:', 'node:']) {
  if (i18nTranslatorWorkerOut.includes(token)) {
    console.error(`WORKERS-SAFE FAIL: i18n-translator/worker bundle contains forbidden token: ${token}`)
    process.exit(1)
  }
}
console.log('WORKERS-SAFE PASS: i18n-translator/worker bundles without react/cloudflare/node: imports')

// Quotes are a pure browser/edge-safe capability, not an import of the manual delivery engine.
const shippingQuoteBundle = await build({
  stdin: {
    contents: "import { quoteShipping } from '@openprim/commerce-fulfillment/shipping'; globalThis.shippingQuote = quoteShipping;",
    resolveDir: process.cwd(),
    sourcefile: 'shipping-quote-bundle-proof.mjs',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
  logLevel: 'silent',
})
const shippingQuoteOutput = shippingQuoteBundle.outputFiles[0].text
const shippingQuoteBytes = Buffer.byteLength(shippingQuoteOutput, 'utf8')
const shippingQuoteInputs = Object.keys(shippingQuoteBundle.metafile.inputs)
if (shippingQuoteBytes > 16 * 1024 || shippingQuoteInputs.some(input => /(?:drizzle|manual|tokens|postgres|node:)/.test(input))) {
  throw new Error(`Shipping quote dependency boundary failed (${shippingQuoteBytes} bytes)`)
}
console.log(`TREE-SHAKE PASS: shipping quotes ${shippingQuoteBytes} bytes, no manual/database/token runtime`)

// Pure promotion consumers do not acquire the optional recipient/reservation engine.
const promotionMathBundle = await build({
  stdin: {
    contents: "import { applyPromo, validatePromo } from '@openprim/commerce-promotions'; globalThis.promotionMath = [applyPromo, validatePromo];",
    resolveDir: process.cwd(), sourcefile: 'promotion-math-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
const promotionMathOutput = promotionMathBundle.outputFiles[0].text
for (const token of ['promo_reservation', 'promo_recipient', 'reservePromotion', 'createPromotion', 'readCheckout']) {
  if (promotionMathOutput.includes(token)) throw new Error(`Promotion math imported optional lifecycle runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: promotion math ${Buffer.byteLength(promotionMathOutput, 'utf8')} bytes, no optional recipient/reservation engine`)

// Pure commission math does not acquire paid-conversion state or account orchestration.
const commissionMathBundle = await build({
  stdin: {
    contents: "import { computeCommission, computePercentageCommission } from '@openprim/affiliate'; globalThis.commissionMath = [computeCommission, computePercentageCommission];",
    resolveDir: fileURLToPath(new URL('../packages/affiliate/', import.meta.url)), sourcefile: 'commission-math-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/ledger', '@openprim/ledger/*', '@openprim/billing', '@openprim/billing/*'],
})
const commissionMathOutput = commissionMathBundle.outputFiles[0].text
for (const token of ['affiliate_program_conversion', 'freezeProgramConversion', 'reconcileProgramConversion', 'creditAccount', 'reserveAccountFunds']) {
  if (commissionMathOutput.includes(token)) throw new Error(`Commission math imported optional conversion/account runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: commission math ${Buffer.byteLength(commissionMathOutput, 'utf8')} bytes, no conversion/account orchestration`)

// A receipt-only conversion consumer must not acquire the optional promotion implementation.
const conversionOnlyBundle = await build({
  stdin: {
    contents: "import { freezeProgramConversion, reconcileProgramConversion } from '@openprim/affiliate/conversions'; globalThis.conversions = [freezeProgramConversion, reconcileProgramConversion];",
    resolveDir: fileURLToPath(new URL('../packages/affiliate/', import.meta.url)), sourcefile: 'conversion-only-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent', metafile: true,
  external: ['drizzle-orm', 'drizzle-orm/*', '@openprim/db', '@openprim/ledger', '@openprim/ledger/*'],
})
const conversionOnlyOutput = conversionOnlyBundle.outputFiles[0].text
for (const token of ['@openprim/commerce-promotions', 'createPromotion', 'sealPromotionPolicy', 'promo_recipient', 'promo_reservation']) {
  if (conversionOnlyOutput.includes(token)) throw new Error(`Conversion-only import acquired optional promotion runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: conversion-only import ${Buffer.byteLength(conversionOnlyOutput, 'utf8')} bytes, no optional promotion runtime`)

// Ordinary inventory reservation callers do not acquire the optional source-reconciliation workflow.
const stockCoreBundle = await build({
  stdin: {
    contents: "import { reserve, getAvailability } from '@openprim/commerce-inventory'; globalThis.stockCore = [reserve, getAvailability];",
    resolveDir: fileURLToPath(new URL('../packages/commerce-inventory/', import.meta.url)), sourcefile: 'stock-core-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', 'drizzle-orm/*', '@openprim/db'],
})
const stockCoreOutput = stockCoreBundle.outputFiles[0].text
for (const token of ['readCommitment', 'commitStockReservation', 'reconcileStockReservation']) {
  if (stockCoreOutput.includes(token)) throw new Error(`Stock core imported optional commitment workflow: ${token}`)
}
console.log(`TREE-SHAKE PASS: stock core ${Buffer.byteLength(stockCoreOutput, 'utf8')} bytes, no optional commitment workflow`)

// Tax line pricing is deterministic arithmetic, not a provider/database runtime.
const taxLineBundle = await build({
  stdin: {
    contents: "import { priceTaxedLines } from '@openprim/tax/line-pricing'; globalThis.taxLinePricing = priceTaxedLines;",
    resolveDir: process.cwd(), sourcefile: 'tax-line-pricing-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent', metafile: true,
})
const taxLineOutput = taxLineBundle.outputFiles[0].text
for (const token of ['drizzle-orm', '@openprim/db', 'stripe', 'process.env', 'fetch(']) {
  if (taxLineOutput.includes(token)) throw new Error(`Pure tax pricing acquired unrelated runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: tax line pricing ${Buffer.byteLength(taxLineOutput, 'utf8')} bytes, no provider/database runtime`)

// The opt-in funded-order lifecycle must not leak into a root-only order reader bundle.
const orderReadBundle = await build({
  stdin: {
    contents: "import { getOrderById } from '@openprim/commerce-orders'; globalThis.orderReader = getOrderById;",
    resolveDir: fileURLToPath(new URL('../packages/commerce-orders/', import.meta.url)), sourcefile: 'orders-read-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/billing'],
})
const orderReadOutput = orderReadBundle.outputFiles[0].text
for (const token of ['order_finance_refund', 'bindOrderFinance', 'consumeAccountReservation', 'restoreAccountFunds']) {
  if (orderReadOutput.includes(token)) throw new Error(`Root order reader imported optional finance runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: order reader ${Buffer.byteLength(orderReadOutput, 'utf8')} bytes, no optional funding/account settlement`)

// Reading the legacy checkout status must not import the opt-in purchase orchestration.
const legacyStatusBundle = await build({
  stdin: { contents: "import { getCheckoutStatus } from '@openprim/commerce-checkout'; globalThis.checkoutStatus = getCheckoutStatus;",
    resolveDir: fileURLToPath(new URL('../packages/commerce-checkout/', import.meta.url)), sourcefile: 'legacy-checkout-status-proof.mjs' },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/billing'],
})
const legacyStatusOutput = legacyStatusBundle.outputFiles[0].text
for (const name of ['purchase_session', 'freezeProgramConversion', 'recordOrderPayment', 'reservePromotion', 'purchase.changed']) {
  if (legacyStatusOutput.includes(name)) throw new Error(`Legacy status reader imports optional purchase runtime: ${name}`)
}
console.log(`TREE-SHAKE PASS: legacy checkout status ${Buffer.byteLength(legacyStatusOutput, 'utf8')} bytes, no optional purchase/reward orchestration`)

// Root marketplace identity/commission consumers do not pull optional seller-account orchestration.
const marketplaceCoreBundle = await build({
  stdin: {
    contents: "import { computeVendorSplits } from '@openprim/commerce-marketplace'; globalThis.marketplaceSplits = computeVendorSplits;",
    resolveDir: fileURLToPath(new URL('../packages/commerce-marketplace/', import.meta.url)), sourcefile: 'marketplace-core-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/commerce-catalog', '@openprim/commerce-orders'],
})
const marketplaceCoreOutput = marketplaceCoreBundle.outputFiles[0].text
for (const token of ['seller_terms', 'seller_account_link', 'purchase_session', 'sendReviewedPayout']) {
  if (marketplaceCoreOutput.includes(token)) throw new Error(`Marketplace core imported optional seller runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: marketplace core ${Buffer.byteLength(marketplaceCoreOutput, 'utf8')} bytes, no optional seller settlement runtime`)
// Existing invoice issuance must not acquire optional issuer credential storage or encryption at import time.
const invoiceRootBundle = await build({
  stdin: {
    contents: "import { issueInvoice } from '@openprim/invoicing'; globalThis.invoiceIssue = issueInvoice;",
    resolveDir: fileURLToPath(new URL('../packages/invoicing/', import.meta.url)), sourcefile: 'invoice-root-bundle-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db'],
})
const invoiceRootOutput = invoiceRootBundle.outputFiles[0].text
for (const token of ['invoice_issuer_connection', 'connectInvoiceIssuer', 'encryptSecret', 'decryptSecret']) {
  if (invoiceRootOutput.includes(token)) throw new Error(`Root invoice entrypoint imported issuer credential runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: invoice issuance ${Buffer.byteLength(invoiceRootOutput, 'utf8')} bytes, no optional issuer credential runtime`)

// Root invoice issuance must not pull opt-in issuer storage, document preparation or decryption.
const invoiceCoreBundle = await build({
  stdin: {
    contents: "import { issueInvoice } from '@openprim/invoicing'; globalThis.invoiceIssuer = issueInvoice;",
    resolveDir: fileURLToPath(new URL('../packages/invoicing/', import.meta.url)), sourcefile: 'invoice-core-proof.mjs',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent', external: ['drizzle-orm'],
})
const invoiceCoreOutput = invoiceCoreBundle.outputFiles[0].text
for (const token of ['invoice_prepared_document', 'invoice_issuer_connection', 'decryptSecret', 'extractVat']) {
  if (invoiceCoreOutput.includes(token)) throw new Error(`Root invoice protocol imported optional bound-document runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: invoice core ${Buffer.byteLength(invoiceCoreOutput, 'utf8')} bytes, no bound-document/credential runtime`)

const completePurchaseBrowser = await build({
  stdin: { contents: "import { PurchaseProvider, usePurchase, revivePurchaseResponse } from '@openprim/commerce-checkout-react/purchase'; globalThis.purchaseBindings = [PurchaseProvider,usePurchase,revivePurchaseResponse];",
    resolveDir: fileURLToPath(new URL('../packages/commerce-checkout-react/', import.meta.url)), sourcefile: 'purchase-browser-bundle.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent',
  external: ['react', 'react-dom'],
})
const completePurchaseBrowserOutput = completePurchaseBrowser.outputFiles[0].text
for (const forbidden of ['stock_reservation', 'invoice_issuer_connection', 'ledger_account_credit', 'preparePurchase(', 'recordPurchaseOutcome(', 'stripe-node', 'node:crypto', 'drizzle-orm', 'pgTable', 'PgColumn', 'order_line', 'vendor_split', 'refund_intent']) {
  if (completePurchaseBrowserOutput.includes(forbidden)) throw new Error(`Complete purchase UI imported server runtime: ${forbidden}`)
}
console.log(`TREE-SHAKE PASS: complete purchase React ${Buffer.byteLength(completePurchaseBrowserOutput, 'utf8')} bytes, no database/provider server engine`)
const marketplaceCoreDocumentsIsolation = await build({
  stdin: { contents: "import { computeVendorSplits } from '@openprim/commerce-marketplace'; globalThis.vendorMath = computeVendorSplits;",
    resolveDir: fileURLToPath(new URL('../packages/commerce-marketplace/', import.meta.url)), sourcefile: 'marketplace-invoice-isolation.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent',
  external: ['drizzle-orm', '@openprim/db', '@openprim/commerce-orders', '@openprim/commerce-catalog'],
})
const marketplaceCoreDocumentsOutput = marketplaceCoreDocumentsIsolation.outputFiles[0].text
for (const forbidden of ['purchase_invoice_plan', 'invoice_issuer_connection', 'prepareMarketplacePurchase', 'issueMarketplaceDocument']) {
  if (marketplaceCoreDocumentsOutput.includes(forbidden)) throw new Error(`Core vendor math imported optional document runtime: ${forbidden}`)
}
console.log(`TREE-SHAKE PASS: marketplace core ${Buffer.byteLength(marketplaceCoreDocumentsOutput, 'utf8')} bytes, no optional invoice-source/credential runtime`)

const pureOrderContract = await build({
  stdin: { contents: "export * from '@openprim/commerce-orders/contract';",
    resolveDir: fileURLToPath(new URL('../packages/commerce-orders/', import.meta.url)), sourcefile: 'pure-order-contract.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent',
})
const pureOrderOutput = pureOrderContract.outputFiles[0].text
for (const token of ['drizzle-orm', 'pgTable', 'PgColumn', 'order_line', 'vendor_split', 'refund_intent', 'node:']) {
  if (pureOrderOutput.includes(token)) throw new Error(`Original order contract imported server runtime: ${token}`)
}
console.log(`TREE-SHAKE PASS: original order contract ${Buffer.byteLength(pureOrderOutput, 'utf8')} bytes, no persistence or server dependencies`)

const sellerWorkspaceBundle = await build({
  stdin: { contents: "import { SellerSettlementProvider, useSellerSettlement, reviveSellerWorkspace } from '@openprim/commerce-marketplace-react/settlement'; globalThis.sellerWorkspace = [SellerSettlementProvider,useSellerSettlement,reviveSellerWorkspace];",
    resolveDir: fileURLToPath(new URL('../packages/commerce-marketplace-react/', import.meta.url)), sourcefile: 'seller-browser-bundle.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent', external: ['react', 'react-dom'],
})
const sellerWorkspaceOutput = sellerWorkspaceBundle.outputFiles[0].text
for (const forbidden of ['ledger_account_credit', 'seller_earning', 'sendReviewedPayout', 'recordVerifiedSellerDestination', 'drizzle-orm']) {
  if (sellerWorkspaceOutput.includes(forbidden)) throw new Error(`Seller browser binding imported a server engine: ${forbidden}`)
}
console.log(`TREE-SHAKE PASS: seller workspace React ${Buffer.byteLength(sellerWorkspaceOutput, 'utf8')} bytes, no database/payout server engine`)

const programBrowser = await build({
  stdin: { contents: "export { ProgramProvider, usePrograms, reviveProgramWorkspace } from '@openprim/affiliate-react';",
    resolveDir: fileURLToPath(new URL('../packages/affiliate-react/', import.meta.url)), sourcefile: 'program-workspace-browser.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent', external: ['react', 'react-dom'],
})
const programBrowserOutput = programBrowser.outputFiles[0].text
for (const token of ['drizzle-orm', 'pgTable', 'PgColumn', 'affiliate_program_conversion', 'ledger_account', 'requestReviewedPayoutInTransaction', 'freezeProgramConversion', 'node:']) {
  if (programBrowserOutput.includes(token)) throw new Error(`Program workspace imported a server engine: ${token}`)
}
console.log(`TREE-SHAKE PASS: affiliate React workspace ${Buffer.byteLength(programBrowserOutput, 'utf8')} bytes, no database/earning/payout engine`)

const ownedCartCoreBundle = await build({
  stdin: { contents: "import { cartReduce } from '@openprim/commerce-cart'; globalThis.cartReducer = cartReduce;",
    resolveDir: fileURLToPath(new URL('../packages/commerce-cart/', import.meta.url)), sourcefile: 'owned-cart-core-proof.mjs' },
  bundle: true, write: false, platform: 'browser', format: 'esm', logLevel: 'silent',
})
const ownedCartCoreOutput = ownedCartCoreBundle.outputFiles[0].text
for (const forbidden of ['owned_cart', 'cart_adoption', 'adoptOwnedCart', 'pg_advisory', 'drizzle-orm', 'createDbCartStore']) {
  if (ownedCartCoreOutput.includes(forbidden)) throw new Error(`Core cart imported optional ownership runtime: ${forbidden}`)
}
console.log(`TREE-SHAKE PASS: cart core ${Buffer.byteLength(ownedCartCoreOutput, 'utf8')} bytes, no owned-cart database runtime`)

const ownedCartReactBundle = await build({
  stdin: { contents: "import { OwnedCartProvider, useOwnedCart, reviveOwnedCart } from '@openprim/commerce-cart-react/ownership'; globalThis.ownedCart = { OwnedCartProvider, useOwnedCart, reviveOwnedCart };",
    resolveDir: fileURLToPath(new URL('../packages/commerce-cart-react/', import.meta.url)), sourcefile: 'owned-cart-react-proof.mjs' },
  bundle: true, write: false, format: 'esm', platform: 'browser', external: ['react', 'react/jsx-runtime'], logLevel: 'silent',
})
const ownedCartReactOutput = ownedCartReactBundle.outputFiles[0].text
for (const marker of ['owned_cart_operation', 'pg_advisory', 'drizzle-orm', 'createDbCartStore', 'withTransactionIdentity']) {
  if (ownedCartReactOutput.includes(marker)) throw new Error(`Owned-cart browser imported server runtime: ${marker}`)
}
console.log(`TREE-SHAKE PASS: owned-cart React ${Buffer.byteLength(ownedCartReactOutput, 'utf8')} bytes, no database or native ownership runtime`)

const originalJobPoll = await build({
  stdin: { contents: "export { claim, markJobCompleted, requeueAfterFailure } from '@openprim/jobs/db-poll';",
    resolveDir: fileURLToPath(new URL('../packages/jobs/', import.meta.url)), sourcefile: 'original-job-poll.mjs' },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent', external: ['drizzle-orm', 'drizzle-orm/pg-core'],
})
const originalJobPollText = originalJobPoll.outputFiles[0].text
for (const token of ['job_lease', 'claimJobLeases', 'JOB_LEASE_LOST', 'recoverExpiredJobLeases']) {
  if (originalJobPollText.includes(token)) throw new Error(`Original job poll imported optional lease implementation: ${token}`)
}
console.log(`TREE-SHAKE PASS: original job polling ${Buffer.byteLength(originalJobPollText, 'utf8')} bytes, no optional lease ownership runtime`)

// Evaluation is an opt-in capability. No model defaults or unrelated transports.
for (const [label, source, forbidden] of [
  ['ai/evaluation', "import { prepareEvaluationRequest, validateEvaluationAnswers, EvaluationError } from '@openprim/ai/evaluation'; globalThis.x = [prepareEvaluationRequest, validateEvaluationAnswers, EvaluationError];", ['ai-gateway.vercel.sh', 'makeVercelEvaluationAdapter', 'GoogleGenAI', 'chat/completions']],
  ['ai/vercel-evaluation', "import { makeVercelEvaluationAdapter } from '@openprim/ai/vercel-evaluation'; globalThis.x = makeVercelEvaluationAdapter;", ['typesafe-ai/jev', 'GoogleGenAI', 'chat/completions', 'anthropic-version']],
]) {
  const result = await build({ stdin: { contents: source, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', logLevel: 'silent' })
  const output = result.outputFiles[0].text
  for (const token of forbidden) {
    if (output.includes(token)) throw new Error(`TREE-SHAKE FAIL: ${label} contains forbidden token ${token}`)
  }
  console.log(`TREE-SHAKE PASS: ${label} remains isolated and model-independent`)
}

await import('./bundle-check-decision.mjs')
await import('./bundle-check-mail.mjs')
