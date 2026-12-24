import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { expect, it } from 'vitest'

// Looks at the file that ships, because it goes into every page.
it('is small and loads nothing else', async () => {
  const built = await readFile(new URL('../dist/browser.js', import.meta.url), 'utf8')
  expect(built).toContain('reportVisit')
  expect(built).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(|\bfrom\s*["']/m)
  // The source with its types and comments has less than 1200 bytes, so this only fails when something else got in.
  expect(gzipSync(built).byteLength).toBeLessThan(1500)
})
