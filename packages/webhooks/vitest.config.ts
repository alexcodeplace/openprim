import { vitestConfig } from '@tooling/vitest-config'

// One file at a time, so that only one PostgreSQL runs.
export default vitestConfig.realPg({ test: { maxWorkers: 1 } })
