import { vitestConfig } from '@tooling/vitest-config'

export default vitestConfig.realPg({
  test: {
    // One Postgres at a time, because each test file starts its own.
    maxWorkers: 1,
  },
})
