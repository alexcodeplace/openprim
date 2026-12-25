// Publishes every package whose version is not on npm yet, then tags the packages and writes one GitHub release for all
// of them. A run that stopped halfway can be repeated, because it goes by what npm and GitHub already have.
//
//   node scripts/release.mjs pending            prints pending=true or pending=false, for $GITHUB_OUTPUT
//   node scripts/release.mjs pack <folder>      needs a build
//   node scripts/release.mjs publish <folder>   needs what pack wrote, and no other package: its job may publish
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const REPOSITORY = 'https://github.com/openprim/openprim'
// GitHub refuses release notes of more than 125,000 characters.
const MAX_NOTES = 120_000

export const tagOf = ({ name, version }) => `${name}@${version}`

/** Each package after the packages it depends on, so that npm never has one whose dependency is missing. */
export function inDependencyOrder(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  const ordered = new Set()
  const visit = (pkg) => {
    if (ordered.has(pkg)) return
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      if (byName.has(name)) visit(byName.get(name))
    }
    ordered.add(pkg)
  }
  packages.forEach(visit)
  return [...ordered]
}

/** What the changelog says about one version, without its heading. */
export function changesOf(changelog, version) {
  const lines = changelog.split('\n')
  const start = lines.indexOf(`## ${version}`)
  if (start < 0) return ''
  const next = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  return lines.slice(start + 1, next < 0 ? undefined : next).join('\n').trim()
}

const isDependencyUpdate = (changes) => changes.split('\n')
  .every((line) => /^(\s*|### Patch Changes|- Updated dependencies.*|  - @openprim\/\S+@\S+)$/.test(line))

export function releaseNotes(released, maxLength = MAX_NOTES) {
  const link = (pkg) => `[${pkg.name} ${pkg.version}](${REPOSITORY}/blob/${encodeURIComponent(tagOf(pkg))}/${pkg.directory}/CHANGELOG.md)`
  const changed = released.filter((pkg) => !isDependencyUpdate(pkg.changes))
  const updated = released.filter((pkg) => isDependencyUpdate(pkg.changes))
  const footer = updated.length > 0 ? [`Only their dependencies changed: ${updated.map(link).join(', ')}.`] : []
  const full = [...changed.map((pkg) => `## ${link(pkg)}\n\n${pkg.changes}`), ...footer].join('\n\n')
  if (full.length <= maxLength) return full
  return [changed.map((pkg) => `- ${link(pkg)}`).join('\n'), ...footer].join('\n\n')
}

function run(command, args, options) {
  return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options })
}

function readPackages() {
  return readdirSync(join(ROOT, 'packages')).map((name) => {
    const directory = `packages/${name}`
    return { ...JSON.parse(readFileSync(join(ROOT, directory, 'package.json'), 'utf8')), directory }
  })
}

/** Whether npm has this version. An older one that npm never got is 'skipped', because a newer run came first. */
export function stateOf(version, metadata) {
  if (metadata === null) return 'missing'
  if (version in metadata.versions) return 'published'
  return version.localeCompare(metadata['dist-tags'].latest, 'en', { numeric: true }) < 0 ? 'skipped' : 'missing'
}

async function readState({ name, version }) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })
  if (response.status !== 404 && !response.ok) throw new Error(`npm answered ${response.status} for ${name}`)
  return stateOf(version, response.ok ? await response.json() : null)
}

async function currentPackages() {
  const packages = inDependencyOrder(readPackages())
  const states = await Promise.all(packages.map(readState))
  const current = packages.filter((_, index) => states[index] !== 'skipped')
  const missing = packages.filter((_, index) => states[index] === 'missing')
  // Code that waits for its version would go out under a version whose changelog doesn't mention it.
  const waiting = readdirSync(join(ROOT, '.changeset')).filter((file) => file.endsWith('.md') && file !== 'README.md')
  if (missing.length > 0 && waiting.length > 0) {
    throw new Error(`Not publishing ${missing.map(tagOf).join(', ')}: run changeset:version for ${waiting.join(', ')} first`)
  }
  return { current, missing }
}

function untagged(packages) {
  const tags = new Set(run('git', ['ls-remote', '--tags', 'origin']).split('\n').map((line) => line.split('refs/tags/')[1]))
  return packages.filter((pkg) => !tags.has(tagOf(pkg)))
}

/** The file name pnpm pack uses. */
export const tarballOf = ({ name, version }) => `${name.slice(1).replace('/', '-')}-${version}.tgz`

function writeRelease(released) {
  const [date, commit] = run('git', ['show', '-s', '--format=%cs %h', 'HEAD']).trim().split(' ')
  const name = `release-${date}-${commit}`
  const notes = join(mkdtempSync(join(tmpdir(), 'openprim-notes-')), 'notes.md')
  writeFileSync(notes, releaseNotes(released.map((pkg) => ({
    ...pkg,
    changes: changesOf(readFileSync(join(ROOT, pkg.directory, 'CHANGELOG.md'), 'utf8'), pkg.version),
  }))))
  const existing = JSON.parse(run('gh', ['release', 'list', '--limit', '100', '--json', 'tagName']))
  if (!existing.some(({ tagName }) => tagName === name)) {
    const count = released.length === 1 ? tagOf(released[0]) : `${released.length} packages`
    run('gh', ['release', 'create', name, '--target', run('git', ['rev-parse', 'HEAD']).trim(), '--title', `${date}: ${count}`, '--notes-file', notes])
  }
  // The tags come last: a package without one is what makes a repeated run come back here.
  for (const pkg of released) run('git', ['tag', '--force', tagOf(pkg)])
  run('git', ['push', 'origin', ...released.map((pkg) => `refs/tags/${tagOf(pkg)}`)])
}

async function main(command, folder) {
  const { current, missing } = await currentPackages()
  if (command === 'pending') {
    console.log(`pending=${missing.length > 0 || untagged(current).length > 0}`)
  } else if (command === 'pack' && folder) {
    // pnpm writes the real versions in place of workspace: and catalog:.
    for (const pkg of missing) run('pnpm', ['pack', '--pack-destination', resolve(folder)], { cwd: join(ROOT, pkg.directory) })
  } else if (command === 'publish' && folder) {
    for (const pkg of missing) {
      run('npm', ['publish', join(resolve(folder), tarballOf(pkg)), '--access', 'public'], { stdio: 'inherit' })
    }
    const released = untagged(current)
    if (released.length > 0) writeRelease(released)
  } else {
    throw new Error('Usage: node scripts/release.mjs pending | pack <folder> | publish <folder>')
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(...process.argv.slice(2))
