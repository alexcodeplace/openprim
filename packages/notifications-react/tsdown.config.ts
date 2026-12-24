import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

// `@openprim/notifications` is types-only at runtime for inbox imports;
// `@openprim/ui-primitives` is a workspace dep. `react`/`react-dom` are peers.
export default defineConfig(
  tsdownBase({
    entry: ['src/index.tsx'],
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/notifications',
      '@openprim/ui-primitives',
      '@openprim/util',
    ],
  }),
)
