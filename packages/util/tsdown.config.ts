import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/relative-url.ts',
      'src/crypto.ts',
      'src/tokens.ts',
      'src/csrf.ts',
      'src/config.ts',
      'src/logger.ts',
      'src/error-reporter.ts',
      'src/error-reporter/testing.ts',
      'src/idempotency.ts',
      'src/idempotency/testing.ts',
      'src/http-cache-headers.ts',
      'src/health.ts',
      'src/maintenance.ts',
      'src/password.ts',
      'src/memo.ts',
      'src/preload.ts',
      'src/preload/browser.ts',
      'src/datetime.ts',
      'src/timezone.ts',
      'src/fts/sanitize-tsquery.ts',
      'src/fts/safe-headline.ts',
      'src/fts/rank.ts',
      'src/template.ts',
      'src/template/text.ts',
    ],
    neverBundle: ['parse5'],
  }),
)
