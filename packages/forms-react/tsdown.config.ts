import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

// `@openprim/forms` is types-only at runtime for form imports;
// `@openprim/ui-primitives` is a workspace dep. `react`/`react-dom` are peers.
export default defineConfig(
  tsdownBase({
    entry: ['src/index.tsx'],
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/forms',
      '@openprim/ui-primitives',
      '@openprim/util',
    ],
  }),
)
