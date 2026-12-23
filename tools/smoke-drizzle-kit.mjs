// Packs a few packages, installs the tarballs in an empty project and runs drizzle-kit generate on their tables.
// Drizzle Kit exits with 0 when it cannot load a schema file, so this looks for the tables it made.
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

try {
  fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
  for (const { name, peers = [], schema, tables } of CASES) {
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
  }
  console.log(`SMOKE DRIZZLE KIT PASS: drizzle-kit generate made the tables of ${CASES.map(({ name }) => name).join(', ')} from their tarballs`)
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
