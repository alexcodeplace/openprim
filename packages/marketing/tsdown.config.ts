import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/self-managed.ts',
      'src/brevo.ts',
      'src/segments.ts',
      'src/scheduling.ts',
      'src/automation.ts',
    ],
    neverBundle: ['@openprim/mail', '@openprim/util'],
  }),
)
