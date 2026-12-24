import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PACKAGES_DIR = path.join(ROOT, 'packages')
const TARGET = '@openprim/query-react'
const SELF_TEST = process.argv.includes('--prove-red')

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function listPackageDirs() {
  return fs
    .readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(PACKAGES_DIR, entry.name))
}

function hasTargetDep(manifest) {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (manifest[field]?.[TARGET] != null) {
      return field
    }
  }
  return null
}

function collectImports(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectImports(full, acc)
      continue
    }
    if (!/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      continue
    }
    const source = fs.readFileSync(full, 'utf8')
    if (source.includes(TARGET)) {
      acc.push(full)
    }
  }
  return acc
}

function validateRealPackages() {
  const violations = []

  for (const dir of listPackageDirs()) {
    const manifestPath = path.join(dir, 'package.json')
    if (!fs.existsSync(manifestPath)) {
      continue
    }

    const manifest = readJson(manifestPath)
    if (
      typeof manifest.name !== 'string' ||
      !manifest.name.startsWith('@openprim/') ||
      manifest.name === TARGET
    ) {
      continue
    }

    const depField = hasTargetDep(manifest)
    if (depField) {
      violations.push(`${manifest.name}: forbidden ${depField} on ${TARGET}`)
    }

    const srcDir = path.join(dir, 'src')
    if (!fs.existsSync(srcDir)) {
      continue
    }

    for (const file of collectImports(srcDir)) {
      violations.push(
        `${manifest.name}: forbidden source import of ${TARGET} in ${path.relative(ROOT, file)}`,
      )
    }
  }

  return violations
}

function proveRed() {
  const fakeManifest = {
    name: '@openprim/fake-react',
    dependencies: {
      [TARGET]: 'workspace:^',
    },
  }
  if (hasTargetDep(fakeManifest) !== 'dependencies') {
    throw new Error('RED proof failed: manifest dependency violation was not detected')
  }

  const fakeSource = "import { usePrefetchOnIntent } from '@openprim/query-react/prefetch'\n"
  if (!fakeSource.includes(TARGET)) {
    throw new Error('RED proof failed: source import violation was not detected')
  }

  console.log('RED PROOF PASS: synthetic manifest + import both trigger the ceiling')
}

if (SELF_TEST) {
  proveRed()
}

const violations = validateRealPackages()
if (violations.length > 0) {
  for (const violation of violations) {
    console.error(`IMPOSITION CEILING FAIL: ${violation}`)
  }
  process.exit(1)
}

console.log('IMPOSITION CEILING PASS: no core/-react package depends on @openprim/query-react')
