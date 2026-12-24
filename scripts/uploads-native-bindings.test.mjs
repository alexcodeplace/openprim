import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const packageUrl = new URL('../packages/uploads/', import.meta.url)
const read = relative => readFileSync(new URL(relative, packageUrl), 'utf8')

test('uploads native binding proof runs through the ordinary lifecycle typecheck', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.scripts.typecheck, 'tsc --noEmit && tsc --project fixtures/tsconfig.json')
  const fixture = JSON.parse(read('fixtures/tsconfig.json'))
  assert.equal(fixture.compilerOptions.strict, true)
  assert.equal(fixture.compilerOptions.noEmit, true)
  assert.deepEqual(fixture.compilerOptions.types, ['@cloudflare/workers-types'])
  assert.deepEqual(fixture.files, ['native-binding.ts'])
})

test('native fixture keeps both real binding representations and the negative incomplete-handle case', () => {
  const source = read('fixtures/native-binding.ts')
  assert.match(source, /R2Bucket as ImportedR2Bucket/)
  assert.match(source, /declare const globalBinding: R2Bucket/)
  assert.match(source, /declare const importedBinding: ImportedR2Bucket/)
  for (const name of ['globalBinding', 'importedBinding', 'incompleteBinding']) {
    assert.ok(source.includes(`r2Multipart(${name})`))
  }
  assert.match(source, /@ts-expect-error.*native completion\/abort boundary must remain required/)
  assert.doesNotMatch(source, /@ts-ignore|as unknown|as any/)
})
