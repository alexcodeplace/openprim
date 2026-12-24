// Looks at the built files, because what a bundler finds there is what ends up in a Worker.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { isBuiltin } from 'node:module'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'

const root = new URL('../', import.meta.url)
const { exports } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { exports: Record<string, { import: string }> }

/** Everything outside this package that a file imports, itself or through other files. */
function importsOf(file: URL, seen = new Set<string>()): string[] {
  if (seen.has(file.href)) return []
  seen.add(file.href)
  // Only whole statements and `import()`, because a text or a comment can have the same words in it.
  const imports = /(?:^|;)\s*(?:import|export)\s*(?:[\w$\s{},*]*\bfrom\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/gm
  const names = [...readFileSync(file, 'utf8').matchAll(imports)].map((match) => (match[1] ?? match[2])!)
  return names.flatMap((name) => (name.startsWith('.') ? importsOf(new URL(name, file), seen) : [name]))
}

it('needs Node only in public-address/node', () => {
  const needNode = Object.entries(exports).filter(([, target]) => importsOf(new URL(target.import, root)).some(isBuiltin)).map(([name]) => name)
  expect(needNode).toEqual(['./public-address/node'])
})

it('never asks a proxy, which would look the name up itself', async () => {
  const asked: (string | undefined)[] = []
  const proxy = createServer((request, response) => { asked.push(request.url); response.end('from the proxy') })
  proxy.on('connect', (request, socket) => { asked.push(request.url); socket.destroy() })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  try {
    const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const script = `
      import { get } from 'node:http'
      import { publicFetch } from ${JSON.stringify(new URL(exports['./public-address/node']!.import, root).href)}
      await new Promise((resolve) => get('http://control.example.com/', (answer) => answer.resume().on('end', resolve)).on('error', resolve))
      await publicFetch('http://hooks.example.com/', { signal: AbortSignal.timeout(5000) }).catch(() => undefined)
      await publicFetch('https://hooks.example.com/', { signal: AbortSignal.timeout(5000) }).catch(() => undefined)
      process.exit()`
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, HTTPS_PROXY: address, http_proxy: address, https_proxy: address, NO_PROXY: '', no_proxy: '' },
    })
    await new Promise((resolve) => { child.on('close', resolve) })
    // The first request shows that this process does use the proxy for everything else.
    expect(asked).toEqual(['http://control.example.com/'])
  } finally {
    proxy.close()
  }
}, 30_000)
