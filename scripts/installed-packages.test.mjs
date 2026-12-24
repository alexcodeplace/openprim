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

const DATABASE = ['drizzle-orm', '@openprim/db', '@openprim/record-store']

for (const name of [
  'auth', 'forms', 'mail', 'marketing', 'notifications', 'record-store', 'search', 'tax', 'tenancy', 'uploads',
]) {
  test(`@openprim/${name} installs no database packages`, () => {
    assert.deepEqual(installedPackages(`packages/${name}`).filter((installed) => DATABASE.includes(installed)), [])
  })
}

// `createJobs` keeps the jobs in a database. tools/bundle-check.mjs makes sure that `/cf-queues` loads none of it.
test('@openprim/jobs installs @openprim/db and drizzle-orm', () => {
  assert.deepEqual(installedPackages('packages/jobs').filter((installed) => DATABASE.includes(installed)), ['@openprim/db', 'drizzle-orm'])
})

for (const name of ['auth', 'billing']) {
  test(`@openprim/${name} installs only @openprim/util`, () => {
    assert.deepEqual(installedPackages(`packages/${name}`), ['@openprim/util'])
  })
}
