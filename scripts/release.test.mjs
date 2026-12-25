import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changesOf, inDependencyOrder, releaseNotes, stateOf, tarballOf } from './release.mjs'

const CHANGELOG = `# @openprim/mail

## 0.5.4

### Patch Changes

- Attachments keep their names.

## 0.5.3

### Patch Changes

- Updated dependencies [abc1234]
  - @openprim/util@0.4.1
`

test('a package comes after everything it depends on', () => {
  const names = inDependencyOrder([
    { name: '@openprim/orders', dependencies: { '@openprim/db': 'workspace:^', zod: 'catalog:' }, peerDependencies: { '@openprim/ledger': 'workspace:^' } },
    { name: '@openprim/ledger', dependencies: { '@openprim/db': 'workspace:^' } },
    { name: '@openprim/db' },
  ]).map((pkg) => pkg.name)
  assert.deepEqual(names, ['@openprim/db', '@openprim/ledger', '@openprim/orders'])
})

test('a version that a newer one overtook is not published any more', () => {
  const metadata = { versions: { '1.9.0': {}, '1.10.0': {} }, 'dist-tags': { latest: '1.10.0' } }
  assert.equal(stateOf('1.10.0', metadata), 'published')
  assert.equal(stateOf('1.11.0', metadata), 'missing')
  assert.equal(stateOf('1.9.1', metadata), 'skipped')
  assert.equal(stateOf('0.1.0', null), 'missing')
})

test('the tarball has the name that pnpm pack gives it', () => {
  assert.equal(tarballOf({ name: '@openprim/commerce-cart-react', version: '1.2.3' }), 'openprim-commerce-cart-react-1.2.3.tgz')
})

test('the changes of a version end where the next version starts', () => {
  assert.equal(changesOf(CHANGELOG, '0.5.4'), '### Patch Changes\n\n- Attachments keep their names.')
  assert.match(changesOf(CHANGELOG, '0.5.3'), /@openprim\/util@0\.4\.1$/)
  assert.equal(changesOf(CHANGELOG, '0.5'), '')
})

test('the notes describe changes and only name the packages with new dependencies', () => {
  const mail = { name: '@openprim/mail', directory: 'packages/mail' }
  const notes = releaseNotes([
    { ...mail, version: '0.5.4', changes: changesOf(CHANGELOG, '0.5.4') },
    { ...mail, version: '0.5.3', changes: changesOf(CHANGELOG, '0.5.3') },
  ])
  assert.match(notes, /^## \[@openprim\/mail 0\.5\.4\]\(https:\/\/github\.com\/openprim\/openprim\/blob\/%40openprim%2Fmail%400\.5\.4\/packages\/mail\/CHANGELOG\.md\)/)
  assert.match(notes, /Attachments keep their names/)
  assert.match(notes, /Only their dependencies changed: \[@openprim\/mail 0\.5\.3\]/)
  assert.doesNotMatch(notes, /abc1234/)
})

test('notes that are too long for GitHub become a list of links', () => {
  const pkg = { name: '@openprim/mail', version: '0.5.4', directory: 'packages/mail', changes: '- ' + 'long '.repeat(100) }
  const notes = releaseNotes([pkg], 300)
  assert.match(notes, /^- \[@openprim\/mail 0\.5\.4\]/)
  assert.doesNotMatch(notes, /long long/)
})
