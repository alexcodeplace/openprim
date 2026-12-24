import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

function hasLicenceOf(shipped, dir) {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.ok(shipped.includes(`${name} ${version}, ${license}`), `names ${name} ${version}, ${license}`)
  assert.ok(shipped.includes(readFileSync(join(dir, 'LICENSE'), 'utf8').trim()), `has the licence text of ${name}`)
}

test('@openprim/util ships the licence of every package in its HTML parser', () => {
  const shipped = readFileSync('packages/util/THIRD_PARTY_LICENSES.txt', 'utf8')
  const parse5 = realpathSync('packages/util/node_modules/parse5')
  const { dependencies } = JSON.parse(readFileSync(join(parse5, 'package.json'), 'utf8'))
  for (const dir of [parse5, ...Object.keys(dependencies).map((name) => join(dirname(parse5), name))]) {
    hasLicenceOf(shipped, dir)
  }
})

test('@openprim/sandbox ships the licence of the engine that is in its build', () => {
  hasLicenceOf(readFileSync('packages/sandbox/THIRD_PARTY_LICENSES.txt', 'utf8'), 'packages/sandbox/node_modules/@jitl/quickjs-wasmfile-release-sync')
})
