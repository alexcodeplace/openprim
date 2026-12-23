import { vitestConfig } from '@tooling/vitest-config'
import { configDefaults } from 'vitest/config'

// The *.cf.test.ts files run inside workerd (vitest.cloudflare.config.ts, the second half of `test`).
export default vitestConfig.realPg({ test: { maxWorkers: 1, exclude: [...configDefaults.exclude, 'src/**/*.cf.test.ts'] } })
