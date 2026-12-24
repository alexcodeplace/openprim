import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/text/index.ts',
      'src/media/index.ts',
      'src/layout/index.ts',
      'src/table/index.ts',
      'src/embed/index.ts',
      'src/dynamic/index.ts',
    ],
  }),
)
