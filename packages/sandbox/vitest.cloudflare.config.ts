import { fileURLToPath } from 'node:url'
import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

// The *.cf.test.ts files run inside workerd, on the built package: only the build puts the engine beside the code.
export default defineConfig({
  resolve: {
    alias: [{ find: /^(?:\.|\.\.\/\.\.\/src\/adapters)\/cloudflare\.js$/, replacement: fileURLToPath(new URL('./dist/adapters/cloudflare.js', import.meta.url)) }],
  },
  plugins: [
    cloudflareTest({
      main: './tests/fixtures/sandbox-worker.ts',
      miniflare: {
        compatibilityDate: '2026-08-19',
        compatibilityFlags: ['nodejs_compat'],
        // Wrangler has this rule by itself. Without its config file, Vite would try to read the engine as code.
        modulesRules: [{ type: 'CompiledWasm', include: ['**/*.wasm'] }],
        durableObjects: { SANDBOX: { className: 'SandboxObject', useSQLite: true } },
      },
    }),
  ],
  test: {
    include: ['src/**/*.cf.test.ts'],
    testTimeout: 60_000,
  },
})
