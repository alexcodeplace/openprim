// Packs a few packages, installs the tarballs in an empty project and runs drizzle-kit generate on their tables.
// Drizzle Kit exits with 0 when it cannot load a schema file, so this looks for the tables it made. With `installer`, it also
// checks that its migration makes the same indexes as our own installer: a unique one that is missing lets wrong rows in.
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
  },
  {
    name: 'tenancy',
    // The peer is optional, so the app installs it.
    peers: ['drizzle-orm'],
    schema: "export { permissionsTable, rolePermissionsTable, rolesTable } from '@openprim/tenancy/rbac-triad'",
    tables: ['tenancy_permissions', 'tenancy_role_permissions', 'tenancy_roles'],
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
    name: 'billing',
    peers: ['drizzle-orm'],
    schema: "export { chargeIntents, webhookEvents } from '@openprim/billing/store-db'",
    tables: ['charge_intents', 'webhook_events'],
    installer: 'pushSchema',
    from: 'billing/store-db',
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

/** The indexes in an empty database after our installer, and in another one after the migration of Drizzle Kit. */
function compareIndexes(name, installer, alike = [], from = name) {
  link('@electric-sql/pglite', packageDir(name))
  fs.writeFileSync(path.join(scratch, `${name}-indexes.mjs`), `
    import fs from 'node:fs'
    import { createPgliteClient } from '@openprim/db/pglite'
    import { ${installer} } from '@openprim/${from}'
    const [ours, kits] = [createPgliteClient(), createPgliteClient()]
    await ${installer}(ours)
    for (const file of fs.readdirSync('./${name}').filter((file) => file.endsWith('.sql'))) await kits.$client.exec(fs.readFileSync('./${name}/' + file, 'utf8'))
    const indexes = async (db) => (await db.$client.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexdef")).rows.map((row) => row.indexdef)
    console.log(JSON.stringify([await indexes(ours), await indexes(kits)]))
    process.exit()`)
  const [ours, kits] = JSON.parse(run(process.execPath, [`${name}-indexes.mjs`], scratch).stdout)
    .map((indexes) => indexes.filter((index) => !alike.some((each) => index.includes(` ${each} ON `))))
  assert.deepEqual(kits, ours, `SMOKE DRIZZLE KIT FAIL: ${SCOPE}${name} makes other indexes with Drizzle Kit than with ${installer}`)
}

try {
  fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
  for (const { name, peers = [], schema, tables, installer, alike, from } of CASES) {
    install(name)
    for (const peer of peers) link(peer, packageDir(name))
    fs.writeFileSync(path.join(scratch, `${name}.ts`), `${schema}\n`)
    const kit = path.join(root, 'node_modules/drizzle-kit/bin.cjs')
    const { stdout, stderr } = run(process.execPath, [kit, 'generate', '--dialect', 'postgresql', '--schema', `./${name}.ts`, '--out', `./${name}`], scratch)
    const out = path.join(scratch, name)
    const migrations = fs.existsSync(out) ? fs.readdirSync(out).filter((file) => file.endsWith('.sql')) : []
    const sql = migrations.map((file) => fs.readFileSync(path.join(out, file), 'utf8')).join('\n')
    const made = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]).sort()
    assert.deepEqual(made, tables, `SMOKE DRIZZLE KIT FAIL: ${SCOPE}${name}\n${stdout}${stderr}`)
    if (installer) compareIndexes(name, installer, alike, from)
  }
  console.log(`SMOKE DRIZZLE KIT PASS: drizzle-kit generate made the tables of ${CASES.map(({ name }) => name).join(', ')} from their tarballs`)
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
