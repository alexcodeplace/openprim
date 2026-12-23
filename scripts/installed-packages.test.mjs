import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installedPackages } from '../tools/installed-packages.mjs'

test('lists what npm installs, through dependencies, optional dependencies and required peers', () => {
  const root = mkdtempSync(join(tmpdir(), 'openprim-installed-'))
  const add = (dir, manifest) => {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(manifest))
  }
  try {
    add('.', {
      name: 'app',
      dependencies: { direct: '1' },
      optionalDependencies: { optional: '1', 'other-platform': '1' },
      devDependencies: { dev: '1' },
    })
    add('node_modules/direct', { name: 'direct', dependencies: { nested: '1' } })
    add('node_modules/direct/node_modules/nested', { name: 'nested', dependencies: { direct: '1' } })
    add('node_modules/optional', {
      name: 'optional',
      peerDependencies: { '@scope/peer': '1', unused: '1' },
      peerDependenciesMeta: { unused: { optional: true } },
    })
    add('node_modules/@scope/peer', { name: '@scope/peer' })
    add('node_modules/dev', { name: 'dev' })
    add('node_modules/unused', { name: 'unused' })

    assert.deepEqual(installedPackages(root), ['@scope/peer', 'direct', 'nested', 'optional', 'other-platform'])

    rmSync(join(root, 'node_modules/@scope/peer'), { recursive: true })
    assert.throws(() => installedPackages(root), /optional needs @scope\/peer, which is not installed/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const name of [
  'auth', 'forms', 'jobs', 'mail', 'marketing', 'notifications', 'record-store', 'search', 'tax', 'tenancy', 'uploads',
]) {
  test(`@openprim/${name} installs no database packages`, () => {
    const database = ['drizzle-orm', '@openprim/db', '@openprim/record-store']
    assert.deepEqual(installedPackages(`packages/${name}`).filter((installed) => database.includes(installed)), [])
  })
}

test('@openprim/billing installs only @openprim/util', () => {
  assert.deepEqual(installedPackages('packages/billing'), ['@openprim/util'])
})
