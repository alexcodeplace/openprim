// Packs a few packages, installs the tarballs in an empty project and runs drizzle-kit generate on their tables.
// Drizzle Kit exits with 0 when it cannot load a schema file, so this looks for the tables it made. With `installer`, it also
// checks that its migration makes the same tables as our own installer: a unique index that is missing lets wrong rows in.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CASES = [
  {
    name: 'entitlements',
    schema: "export { entitlements, entitlementTierGrants } from '@openprim/entitlements'",
    tables: ['entitlement_tier_grants', 'entitlements'],
    installer: 'pushSchema',
  },
  {
    name: 'entitlements',
    schema: "export { ownerExtras, ownerPlans } from '@openprim/entitlements/plans'",
    tables: ['entitlement_extras', 'entitlement_plans'],
    installer: 'pushSchema',
    from: 'entitlements/plans',
  },
  {
    name: 'tenancy',
    // The peer is optional, so the app installs it.
    peers: ['drizzle-orm'],
    schema: "export { permissionsTable, rolePermissionsTable, rolesTable } from '@openprim/tenancy/rbac-triad'",
    tables: ['tenancy_permissions', 'tenancy_role_permissions', 'tenancy_roles'],
    installer: 'pushSchema',
    from: 'tenancy/rbac-triad',
  },
  {
    // Its schema loads the ones of commerce-catalog and commerce-orders.
    name: 'commerce-marketplace',
    schema: "import { marketplaceDbSchema } from '@openprim/commerce-marketplace'\nexport const { orderLine, order, product, vendor } = marketplaceDbSchema",
    tables: ['order', 'order_line', 'product', 'vendor'],
  },
  {
    name: 'commerce-orders',
    schema: "export { order, orderLine, orderStep, refundIntent, vendorSplit } from '@openprim/commerce-orders'",
    tables: ['order', 'order_line', 'order_step', 'refund_intent', 'vendor_split'],
    installer: 'pushSchema',
  },
  {
    name: 'commerce-inventory',
    schema: "export { inventoryItem, stockReservation, stockReturn } from '@openprim/commerce-inventory'",
    tables: ['inventory_item', 'stock_reservation', 'stock_return'],
    installer: 'pushSchema',
  },
  {
    name: 'inventory',
    schema: "import { inventorySchema } from '@openprim/inventory'\nexport const { stockCostLayer, stockItem, stockLocation, stockMovement, stockPosition } = inventorySchema",
    tables: ['stock_cost_layer', 'stock_item', 'stock_location', 'stock_movement', 'stock_position'],
    installer: 'pushSchema',
    // Our installer leaves out items without a SKU. The unique constraint of the table does not count those either.
    alike: ['uq_stock_item_tenant_sku'],
  },
  {
    name: 'taxonomy',
    schema: "export { taxonomyAssignments, taxonomyTerms } from '@openprim/taxonomy/schema'",
    tables: ['taxonomy_assignments', 'taxonomy_terms'],
    installer: 'pushSchema',
  },
  {
    name: 'visits',
    schema: "export { visitsCounts, visitsDays } from '@openprim/visits'",
    tables: ['visits_counts', 'visits_days'],
    installer: 'pushSchema',
  },
  {
    name: 'audit',
    schema: "export { auditLog } from '@openprim/audit'",
    tables: ['audit_log'],
    installer: 'pushSchema',
  },
  {
    name: 'helpdesk',
    schema: "export { slaPolicies, supportAttachments, supportMessages, supportStateTransitions } from '@openprim/helpdesk'",
    tables: ['sla_policies', 'support_attachments', 'support_messages', 'support_state_transitions'],
    installer: 'pushSchema',
  },
  {
    name: 'ledger',
    schema: "export { ledgerEntries, walletBalances } from '@openprim/ledger'",
    tables: ['ledger_entries', 'wallet_balances'],
    installer: 'pushSchema',
  },
  {
    name: 'ledger',
    schema: "export { ledgerEntryVesting, walletVesting } from '@openprim/ledger/vesting'",
    tables: ['ledger_entry_vesting', 'wallet_vesting'],
    installer: 'pushSchema',
    from: 'ledger/vesting',
  },
  {
    name: 'record-store',
    peers: ['drizzle-orm'],
    schema: "export { recordStoreTable } from '@openprim/record-store/querier'",
    tables: ['record_store'],
    installer: 'pushSchema',
    from: 'record-store/querier',
  },
  {
    name: 'db',
    peers: ['drizzle-orm'],
    schema: "export { rateLimits } from '@openprim/db/rate-limit'",
    tables: ['rate_limit_counts'],
    installer: 'pushSchema',
    from: 'db/rate-limit',
  },
  {
    name: 'jobs',
    peers: ['drizzle-orm'],
    schema: "export { jobsTable } from '@openprim/jobs'",
    tables: ['jobs'],
    installer: 'pushSchema',
  },
  {
    name: 'jobs',
    schema: "export { outboxTable } from '@openprim/jobs/outbox'",
    tables: ['outbox'],
    installer: 'pushSchema',
    from: 'jobs/outbox',
  },
  {
    name: 'affiliate',
    schema: "export * from '@openprim/affiliate/schema'",
    tables: ['affiliate_enrollments', 'affiliate_entries', 'affiliate_payout_transfers', 'affiliate_payouts', 'fraud_events', 'referral_links', 'referrals'],
    installer: 'pushSchema',
  },
  {
    name: 'auth',
    peers: ['drizzle-orm'],
    schema: "export { authUsers, serviceTokens, userSessions } from '@openprim/auth/engine-custom'",
    tables: ['auth_users', 'service_tokens', 'user_sessions'],
    installer: 'pushSchema',
    from: 'auth/engine-custom',
  },
  {
    name: 'auth',
    schema: "export { apiKeys } from '@openprim/auth/api-keys'",
    tables: ['api_keys'],
    installer: 'pushSchema',
    from: 'auth/api-keys',
  },
  {
    name: 'auth',
    schema: "export { authLinks } from '@openprim/auth/links'",
    tables: ['auth_links'],
    installer: 'pushSchema',
    from: 'auth/links',
  },
  {
    name: 'auth',
    schema: "export { otpCodes } from '@openprim/auth/otp-email/db'",
    tables: ['auth_otp_codes'],
    installer: 'pushSchema',
    from: 'auth/otp-email/db',
  },
  {
    name: 'auth',
    schema: "export { oauthClients, oauthCodes, oauthTokens } from '@openprim/auth/oauth-provider'",
    tables: ['oauth_clients', 'oauth_codes', 'oauth_tokens'],
    installer: 'pushSchema',
    from: 'auth/oauth-provider',
    // Our installer requires both. Drizzle Kit can't, because older rows don't have them.
    alike: ['oauth_codes.subject_id', 'oauth_codes.tenant_id'],
  },
  {
    name: 'notifications',
    peers: ['drizzle-orm'],
    schema: "export { notifications } from '@openprim/notifications/inbox'",
    tables: ['notifications'],
    installer: 'pushSchema',
    from: 'notifications/inbox',
  },
  {
    name: 'menus',
    schema: "export { menuItems, menus } from '@openprim/menus'",
    tables: ['menu_items', 'menus'],
    installer: 'pushSchema',
  },
  {
    name: 'webhooks',
    schema: "export { webhooksDeliveries, webhooksEndpoints } from '@openprim/webhooks'",
    tables: ['webhooks_deliveries', 'webhooks_endpoints'],
    installer: 'pushSchema',
  },
  {
    name: 'billing',
    peers: ['drizzle-orm'],
    schema: "export { chargeIntents, webhookEvents } from '@openprim/billing/store-db'",
    tables: ['charge_intents', 'webhook_events'],
    installer: 'pushSchema',
    from: 'billing/store-db',
  },
  {
    name: 'billing',
    peers: ['drizzle-orm'],
    schema: "export { billingSubscriptionOwners, billingSubscriptions } from '@openprim/billing/subscriptions'",
    tables: ['billing_subscription_owners', 'billing_subscriptions'],
    installer: 'pushSchema',
    from: 'billing/subscriptions',
  },
  {
    name: 'tenancy',
    schema: "export { members, tenants } from '@openprim/tenancy/store-db'",
    tables: ['tenancy_members', 'tenancy_tenants'],
    installer: 'pushSchema',
    from: 'tenancy/store-db',
  },
  {
    name: 'tenancy',
    schema: "export { members, tenants } from '@openprim/tenancy/store-db'\nexport { invitations } from '@openprim/tenancy/invitations'",
    tables: ['tenancy_invitations', 'tenancy_members', 'tenancy_tenants'],
    installer: 'pushSchema',
    from: 'tenancy/invitations',
  },
]

const SCOPE = '@openprim/'
const root = process.cwd()
const packageDir = (name) => path.join(root, 'packages', name)
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'openprim-drizzle-kit-'))
const modules = path.join(scratch, 'node_modules')
const installed = new Set()

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `SMOKE DRIZZLE KIT FAIL: ${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`)
  return result
}

function link(dependency, from) {
  const target = path.join(modules, dependency)
  if (fs.existsSync(target)) return
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.join(from, 'node_modules', dependency)), target, 'junction')
}

/** The package from its tarball, with the packages it needs. */
function install(name) {
  if (installed.has(name)) return
  installed.add(name)
  const packed = JSON.parse(run('pnpm', ['pack', '--pack-destination', scratch, '--json'], packageDir(name)).stdout)
  const target = path.join(modules, SCOPE, name)
  fs.mkdirSync(target, { recursive: true })
  run('tar', ['-xzf', packed.filename, '--strip-components=1', '-C', target], scratch)
  const manifest = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'))
  const peers = Object.keys(manifest.peerDependencies ?? {}).filter((peer) => manifest.peerDependenciesMeta?.[peer]?.optional !== true)
  for (const dependency of [...Object.keys(manifest.dependencies ?? {}), ...peers]) {
    if (dependency.startsWith(SCOPE)) install(dependency.slice(SCOPE.length))
    else link(dependency, packageDir(name))
  }
}

/**
 * What the tables look like in an empty database after our installer, and in another one after the migration of Drizzle Kit. Our
 * installer changes nothing in the second one.
 */
function compareTables(name, installer, alike = [], from = name) {
  link('@electric-sql/pglite', packageDir(name))
  const id = from.replaceAll('/', '-')
  fs.writeFileSync(path.join(scratch, `${id}-tables.mjs`), `
    import fs from 'node:fs'
    import { pglite } from '@openprim/db/pglite'
    import { ${installer} } from '@openprim/${from}'
    const [ours, kits] = [pglite(), pglite()]
    await ${installer}(ours)
    await ${installer}(ours) // a second time changes nothing
    for (const file of fs.readdirSync('./${id}').filter((file) => file.endsWith('.sql'))) await kits.$client.exec(fs.readFileSync('./${id}/' + file, 'utf8'))
    // Postgres calls a unique index _key, and Drizzle Kit calls it _unique.
    const tables = async (db) => (await db.$client.query(\`
      SELECT regexp_replace(indexdef, '_key ON ', '_unique ON ') AS line FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL
      SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
        || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END || coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '')
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      UNION ALL
      SELECT conrelid::regclass || ' ' || pg_get_constraintdef(oid) FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace AND contype IN ('c', 'f')
      ORDER BY line\`)).rows.map(({ line }) => line)
    const made = await tables(kits)
    await ${installer}(kits)
    console.log(JSON.stringify([await tables(ours), made, await tables(kits)]))
    process.exit()`)
  const [made, kitsMade, after] = JSON.parse(run(process.execPath, [`${id}-tables.mjs`], scratch).stdout)
  assert.deepEqual(after, kitsMade, `SMOKE DRIZZLE KIT FAIL: ${installer} of ${SCOPE}${from} changes tables that Drizzle Kit made`)
  const [ours, kits] = [made, kitsMade].map((lines) => lines.filter((line) => !alike.some((each) => line.startsWith(`${each} `) || line.includes(` ${each} ON `))))
  assert.deepEqual(kits, ours, `SMOKE DRIZZLE KIT FAIL: ${SCOPE}${from} makes other tables with Drizzle Kit than with ${installer}`)
}

try {
  fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
  for (const { name, peers = [], schema, tables, installer, alike, from = name } of CASES) {
    const id = from.replaceAll('/', '-')
    install(name)
    for (const peer of peers) link(peer, packageDir(name))
    fs.writeFileSync(path.join(scratch, `${id}.ts`), `${schema}\n`)
    const kit = path.join(root, 'node_modules/drizzle-kit/bin.cjs')
    const { stdout, stderr } = run(process.execPath, [kit, 'generate', '--dialect', 'postgresql', '--schema', `./${id}.ts`, '--out', `./${id}`], scratch)
    const out = path.join(scratch, id)
    const migrations = fs.existsSync(out) ? fs.readdirSync(out).filter((file) => file.endsWith('.sql')) : []
    const sql = migrations.map((file) => fs.readFileSync(path.join(out, file), 'utf8')).join('\n')
    const made = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort()
    assert.deepEqual(made, tables, `SMOKE DRIZZLE KIT FAIL: ${SCOPE}${from}\n${stdout}${stderr}`)
    if (installer) compareTables(name, installer, alike, from)
  }
  console.log(`SMOKE DRIZZLE KIT PASS: drizzle-kit generate made the tables of ${CASES.map(({ name, from = name }) => from).join(', ')} from their tarballs`)
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
