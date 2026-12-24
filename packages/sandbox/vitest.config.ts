import { configDefaults, defineConfig } from 'vitest/config'

// The Node run. The *.cf.test.ts files run inside workerd (vitest.cloudflare.config.ts, the second half of `test`).
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'src/**/*.cf.test.ts'],
    // Each engine takes up to 48 MB, and a thread is ended only after two silent seconds.
    maxWorkers: 1,
    testTimeout: 60_000,
  },
})
