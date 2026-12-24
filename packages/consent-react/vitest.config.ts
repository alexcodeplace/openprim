import { vitestConfig } from '@tooling/vitest-config'

export default vitestConfig.react({
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
  },
})
