// Firefox ESR 140 lacks CSS anchor positioning. Use Playwright's Firefox build 1489
// (Gecko 140.0.2) with its matching playwright-core driver to test the fallback.
//
// Both artefacts are pinned by digest and downloaded on demand into a directory no
// `playwright install` prunes: $RUNNER_TOOL_CACHE (else $RUNNER_TEMP) in CI, ~/.cache/platform-browsers locally, or
// PLATFORM_BROWSERS_DIR. PLATFORM_FIREFOX_ESR_EXECUTABLE points at an existing binary instead.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Browser, LaunchOptions } from '@playwright/test'

export const FIREFOX_ESR = Object.freeze({
  engine: '140.0.2',
  playwrightBuild: '1489',
  url: 'https://cdn.playwright.dev/dbazure/download/playwright/builds/firefox/1489/firefox-ubuntu-24.04.zip',
  sha256: 'ae92d49125eda3aec61263bcebbc228385813e43d94299f595d3ff8beafeb45b',
})

export const PLAYWRIGHT_CORE_FOR_ESR = Object.freeze({
  version: '1.54.2',
  url: 'https://registry.npmjs.org/playwright-core/-/playwright-core-1.54.2.tgz',
  integrity: 'sha512-n5r4HFbMmWsB4twG7tJLDN9gmBUeSPcsBZiWSE4DnYz9mJMAFqr2ID7+eGC9kpEnxExJ1epttwR59LEWCk8mtA==',
})

function browsersDir(): string {
  if (process.env.PLATFORM_BROWSERS_DIR) return resolve(process.env.PLATFORM_BROWSERS_DIR)
  // The runner's tool cache survives jobs (the pnpm store lives there too), so the 90 MB engine is
  // downloaded once per runner, not once per gate run; the digest check still runs on install.
  if (process.env.RUNNER_TOOL_CACHE) return join(process.env.RUNNER_TOOL_CACHE, 'platform-browsers')
  if (process.env.RUNNER_TEMP) return join(process.env.RUNNER_TEMP, 'platform-browsers')
  return join(homedir(), '.cache', 'platform-browsers')
}

const firefoxDir = () => join(browsersDir(), `firefox-${FIREFOX_ESR.playwrightBuild}`)
const coreDir = () => join(browsersDir(), `playwright-core-${PLAYWRIGHT_CORE_FOR_ESR.version}`)

function firefoxEsrExecutable(): string {
  return process.env.PLATFORM_FIREFOX_ESR_EXECUTABLE || join(firefoxDir(), 'firefox', 'firefox')
}

// A download server that does not answer at once gets two more tries. The digest is checked afterwards.
async function connect(url: string, triesLeft = 2): Promise<Response> {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(600_000) })
  } catch (error) {
    if (triesLeft === 0) throw error
    await new Promise(resolve => setTimeout(resolve, 3_000))
    return connect(url, triesLeft - 1)
  }
}

async function download(url: string, file: string): Promise<void> {
  const response = await connect(url)
  if (!response.ok) throw new Error(`download failed: ${response.status} ${url}`)
  writeFileSync(file, Buffer.from(await response.arrayBuffer()))
}

async function digest(file: string, algorithm: string, encoding: 'hex' | 'base64'): Promise<string> {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

async function installOnce(target: string, install: (staging: string) => Promise<void>): Promise<void> {
  if (existsSync(join(target, '.installed'))) return
  const staging = `${target}.partial-${process.pid}`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    await install(staging)
    writeFileSync(join(staging, '.installed'), new Date().toISOString())
    rmSync(target, { recursive: true, force: true })
    renameSync(staging, target)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Download (once) and verify the pinned Firefox 140 build and playwright-core 1.54.2. */
export async function ensureFirefoxEsr(): Promise<string> {
  if (!process.env.PLATFORM_FIREFOX_ESR_EXECUTABLE) {
    await installOnce(firefoxDir(), async staging => {
      const zip = join(staging, 'firefox.zip')
      await download(FIREFOX_ESR.url, zip)
      const actual = await digest(zip, 'sha256', 'hex')
      if (actual !== FIREFOX_ESR.sha256) throw new Error(`Firefox ${FIREFOX_ESR.engine} build digest mismatch: ${actual}`)
      execFileSync('unzip', ['-q', zip, '-d', staging], { stdio: 'inherit' })
      rmSync(zip)
    })
  }
  await installOnce(coreDir(), async staging => {
    const tgz = join(staging, 'playwright-core.tgz')
    await download(PLAYWRIGHT_CORE_FOR_ESR.url, tgz)
    const actual = `sha512-${await digest(tgz, 'sha512', 'base64')}`
    if (actual !== PLAYWRIGHT_CORE_FOR_ESR.integrity) throw new Error(`playwright-core ${PLAYWRIGHT_CORE_FOR_ESR.version} integrity mismatch: ${actual}`)
    mkdirSync(join(staging, 'node_modules'), { recursive: true })
    execFileSync('tar', ['-xzf', tgz, '-C', join(staging, 'node_modules')])
    renameSync(join(staging, 'node_modules', 'package'), join(staging, 'node_modules', 'playwright-core'))
    rmSync(tgz)
  })
  return firefoxEsrExecutable()
}

interface CoreForEsr {
  firefox: { launch(options: LaunchOptions & { executablePath: string }): Promise<Browser> }
}

/**
 * Launch the Firefox 140 engine; fails if the pinned engine is not what started. The returned
 * Browser comes from playwright-core 1.54.2, so drive its pages with page.evaluate and plain
 * value assertions rather than @playwright/test locators.
 */
export async function launchFirefoxEsr(options: LaunchOptions = {}): Promise<Browser> {
  const executablePath = await ensureFirefoxEsr()
  const core = createRequire(join(coreDir(), 'package.json'))('playwright-core') as CoreForEsr
  const version = (JSON.parse(readFileSync(join(coreDir(), 'node_modules', 'playwright-core', 'package.json'), 'utf8')) as { version: string }).version
  if (version !== PLAYWRIGHT_CORE_FOR_ESR.version) throw new Error(`expected playwright-core ${PLAYWRIGHT_CORE_FOR_ESR.version}, found ${version}`)

  // CI runners can restrict CLONE_NEWUSER, which the Firefox ESR content sandbox needs.
  // Give each run a writable profile and cache directory.
  const firefoxHome = join(process.env.RUNNER_TEMP || process.env.TMPDIR || tmpdir(), `firefox-esr-home-${process.pid}`)
  const firefoxCache = join(firefoxHome, '.cache')
  mkdirSync(firefoxCache, { recursive: true })
  const browserEnv = {
    ...process.env,
    ...options.env,
    HOME: firefoxHome,
    XDG_CACHE_HOME: firefoxCache,
    ...(process.env.CI ? { MOZ_DISABLE_CONTENT_SANDBOX: '1' } : {}),
  }
  const browser = await core.firefox.launch({ headless: true, ...options, env: browserEnv, executablePath })
  if (!browser.version().startsWith('140.')) {
    await browser.close()
    throw new Error(`expected a Firefox 140 engine, launched ${browser.version()}`)
  }
  return browser
}
