import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { undeclaredImports } from './undeclared-imports.mjs'

const TARBALL_SMOKE_PACKAGES = new Set([
  '@openprim/content',
  '@openprim/db',
  '@openprim/fields',
])

// They import modules that only Cloudflare Workers have. Each has tests of its own in workerd.
const ONLY_ON_WORKERS = new Set(['@openprim/sandbox/cloudflare'])

const REQUIRED_PUBLIC_EXPORTS = new Map([
  [
    '@openprim/db',
    {
      './sqlite/d1': {
        runtime: ['d1', 'D1BatchError', 'd1AssertPreviousChanges', 'isD1BatchError'],
        types: ['D1BatchItem', 'D1PreparedContribution', 'D1BatchResult', 'D1Client'],
      },
    },
  ],
  [
    '@openprim/content',
    {
      './migrate': {
        runtime: ['exportContent', 'importContent', 'previewImport', 'startImport', 'getImport', 'continueImport', 'publishImport', 'undoImport'],
        types: ['ContentArchive', 'EntryPartsTransfer', 'ImportJob', 'StartImportOptions'],
      },
      './fields': {
        runtime: ['loadEntry', 'saveEntry', 'restoreEntryVersion'],
        types: ['EntryParts', 'LoadedEntry', 'SaveEntryOptions'],
      },
      './schema': {
        runtime: ['contentSchema'],
        types: ['ContentSchema'],
      },
    },
  ],
  [
    '@openprim/fields',
    {
      '.': {
        runtime: ['recordFields'],
        types: ['RecordFields', 'RecordFieldsOptions'],
      },
      './migrate': {
        runtime: ['recordFieldsTransfer', 'exportFields', 'previewFieldsImport', 'startFieldsImport', 'getFieldsImport', 'continueFieldsImport', 'publishFieldsImport', 'undoFieldsImport'],
        types: ['FieldsExportManifest', 'FieldsImportJob', 'FieldsImportInput', 'RecordFieldsTransfer'],
      },
    },
  ],
])

function listExportEntries(exportsField) {
  const entries = []

  function visit(subpath, value) {
    if (typeof value === 'string') {
      entries.push({ subpath, importTarget: value })
      return
    }

    if (value == null || typeof value !== 'object' || Array.isArray(value)) {
      return
    }

    if (typeof value.import === 'string') {
      entries.push({ subpath, importTarget: value.import })
    }
  }

  if (typeof exportsField === 'string') {
    visit('.', exportsField)
    return entries
  }

  if (exportsField == null || typeof exportsField !== 'object' || Array.isArray(exportsField)) {
    return entries
  }

  const keys = Object.keys(exportsField)
  const conditionMap = keys.every((key) => !key.startsWith('.'))
  if (conditionMap) {
    visit('.', exportsField)
    return entries
  }

  for (const [subpath, value] of Object.entries(exportsField)) {
    visit(subpath, value)
  }
  return entries
}

function shouldSkipExport(subpath, importTarget) {
  return (
    subpath === './package.json' ||
    importTarget.endsWith('.css') ||
    importTarget.endsWith('.d.ts') ||
    importTarget.endsWith('.json')
  )
}

function packPackage(dir, destination) {
  const result = spawnSync('pnpm', ['pack', '--pack-destination', destination, '--json'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(
    result.status,
    0,
    `SMOKE EXPORTS FAIL: pnpm pack failed in ${dir} (${result.stderr.trim() || result.stdout.trim()})`,
  )

  const packed = JSON.parse(result.stdout)
  assert.equal(typeof packed.filename, 'string', `SMOKE EXPORTS FAIL: pnpm pack returned no filename in ${dir}`)
  return packed
}

function linkInstalledDependencies(sourceNodeModules, targetNodeModules, packageName) {
  if (!fs.existsSync(sourceNodeModules)) return

  fs.mkdirSync(targetNodeModules, { recursive: true })
  for (const entry of fs.readdirSync(sourceNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === packageName) continue
    const source = path.join(sourceNodeModules, entry.name)
    const target = path.join(targetNodeModules, entry.name)

    if (entry.name.startsWith('@')) {
      fs.mkdirSync(target, { recursive: true })
      linkInstalledDependencies(source, target, packageName.split('/')[1])
      continue
    }

    if (!fs.existsSync(target)) fs.symlinkSync(source, target, 'junction')
  }
}

async function smokeTarball(root, dir, pkg, entries) {
  const scratch = fs.mkdtempSync(path.join(root, '.smoke-exports-'))
  try {
    const packed = packPackage(dir, scratch)
    linkInstalledDependencies(path.join(dir, 'node_modules'), path.join(scratch, 'node_modules'), pkg.name)
    const packageFiles = new Set(packed.files.map(({ path: file }) => file))
    const requiredFiles = new Set(['package.json'])
    for (const entry of entries) {
      const value = pkg.exports[entry.subpath]
      if (typeof value?.types === 'string') requiredFiles.add(value.types.replace(/^\.\//, ''))
      if (typeof value?.import === 'string') requiredFiles.add(value.import.replace(/^\.\//, ''))
    }
    for (const requiredFile of requiredFiles) {
      assert.ok(
        packageFiles.has(requiredFile),
        `SMOKE EXPORTS FAIL: ${pkg.name} tarball omits ${requiredFile}`,
      )
    }

    const installDir = path.join(scratch, 'node_modules', ...pkg.name.split('/'))
    fs.mkdirSync(installDir, { recursive: true })
    const extract = spawnSync('tar', ['-xzf', packed.filename, '--strip-components=1', '-C', installDir], {
      encoding: 'utf8',
    })
    assert.equal(extract.status, 0, `SMOKE EXPORTS FAIL: could not install ${pkg.name} tarball (${extract.stderr.trim()})`)

    const requiredExports = REQUIRED_PUBLIC_EXPORTS.get(pkg.name) ?? {}
    for (const entry of entries) {
      if (shouldSkipExport(entry.subpath, entry.importTarget)) continue

      const importedModule = await import(pathToFileURL(path.join(installDir, entry.importTarget)).href)
      const required = requiredExports[entry.subpath]
      if (required == null) continue

      for (const exportName of required.runtime) {
        assert.ok(
          exportName in importedModule,
          `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} omits runtime symbol ${exportName}`,
        )
      }

      const exportValue = pkg.exports[entry.subpath]
      assert.equal(
        typeof exportValue?.types,
        'string',
        `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} has no declaration target`,
      )
      const declarations = fs.readFileSync(path.join(installDir, exportValue.types), 'utf8')
      for (const exportName of [...required.runtime, ...required.types]) {
        assert.ok(
          declarations.includes(exportName),
          `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} declarations omit ${exportName}`,
        )
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

async function run() {
  const root = process.cwd()
  const packagesDir = path.join(root, 'packages')
  const packageDirs = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(packagesDir, entry.name))

  const imported = []
  const undeclared = []

  for (const dir of packageDirs) {
    const manifestPath = path.join(dir, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (typeof pkg.name !== 'string' || !pkg.name.startsWith('@openprim/')) {
      continue
    }

    const entries = listExportEntries(pkg.exports)
    for (const entry of entries) {
      const exportValue = pkg.exports?.[entry.subpath]
      if (exportValue != null && typeof exportValue === 'object' && typeof exportValue.types === 'string') {
        const typesTarget = path.resolve(dir, exportValue.types)
        assert.ok(
          fs.existsSync(typesTarget),
          `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} points at missing declarations ${path.relative(root, typesTarget)}`,
        )
      }

      if (typeof entry.importTarget !== 'string' || shouldSkipExport(entry.subpath, entry.importTarget)) {
        continue
      }

      const resolved = path.resolve(dir, entry.importTarget)
      const distDir = path.join(dir, 'dist')
      assert.ok(
        resolved.startsWith(`${distDir}${path.sep}`),
        `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} target must be inside dist`,
      )
      assert.ok(
        fs.existsSync(resolved),
        `SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} points at missing file ${path.relative(root, resolved)}`,
      )

      if (ONLY_ON_WORKERS.has(pkg.name + entry.subpath.slice(1))) continue

      try {
        await import(pathToFileURL(resolved).href)
      } catch (error) {
        const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        throw new Error(`SMOKE EXPORTS FAIL: ${pkg.name} export ${entry.subpath} did not import cleanly (${message})`)
      }

      imported.push(`${pkg.name}${entry.subpath === '.' ? '' : entry.subpath.slice(1)}`)
    }

    for (const { name, files } of undeclaredImports(path.join(dir, 'dist'), pkg)) {
      undeclared.push(`${pkg.name} imports ${name} in dist/${files.join(', dist/')}`)
    }

    if (TARBALL_SMOKE_PACKAGES.has(pkg.name)) {
      await smokeTarball(root, dir, pkg, entries)
    }
  }

  assert.equal(undeclared.length, 0, `SMOKE EXPORTS FAIL: built files import packages their manifest does not declare:\n${undeclared.join('\n')}`)

  console.log(
    `SMOKE EXPORTS PASS: generated export walk imported ${imported.length} built export targets; packed and installed ${TARBALL_SMOKE_PACKAGES.size} public D1 packages`,
  )
}

await run()
