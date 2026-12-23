import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/jsonld.ts',
      'src/sitemap.ts',
      'src/gate.ts',
      'src/canonical.ts',
      'src/hreflang.ts',
      'src/robots.ts',
      'src/head.ts',
    ],
  }),
)
