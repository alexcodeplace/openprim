import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/api-keys/index.ts',
      'src/engine-custom/index.ts',
      'src/engine-better-auth.ts',
      'src/first-admin.ts',
      'src/http.ts',
      'src/links.ts',
      'src/oidc-client.ts',
      'src/oidc-provider-better-auth.ts',
      'src/otp-email.ts',
      'src/otp-email/db.ts',
      'src/oauth-provider/index.ts',
    ],
    // The build copies the types and the few functions auth uses out of @openprim/db, a dev dependency,
    // so installing auth does not install a database.
    neverBundle: [
      '@openprim/util',
      '@openprim/util/actor',
      '@openprim/util/crypto',
      '@openprim/util/csrf',
      '@openprim/util/errors',
      '@openprim/util/outbound-fetch',
      '@openprim/util/rate-limit',
      '@openprim/util/tokens',
      '@openprim/mail',
      'better-auth',
      '@better-auth/oauth-provider',
      'openid-client',
      'better-auth/adapters/drizzle',
      'better-auth/crypto',
      'better-auth/plugins',
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/pglite',
      '@electric-sql/pglite',
    ],
  }),
)
