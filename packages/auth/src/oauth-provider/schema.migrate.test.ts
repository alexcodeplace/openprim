import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema } from './migrate.js'
import { oauthCodes, oauthProviderMigrationSql, oauthProviderSchema } from './schema.js'

const LEGACY_OAUTH_CODES = sql`
  CREATE TABLE oauth_codes (
    id text PRIMARY KEY,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    scope text NOT NULL,
    code_challenge text NOT NULL,
    code_challenge_method text NOT NULL,
    code_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    used_at timestamptz
  )
`

it('pushSchema leaves a table alone that has the same name and is not ours', async () => {
  const db = createPgliteClient({ schema: oauthProviderSchema })
  await db.execute(sql`CREATE TABLE oauth_codes (id text PRIMARY KEY, code text)`)
  await expect(pushSchema(db)).rejects.toMatchObject({ cause: { code: '42703' } })
  const { rows } = await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'oauth_codes' ORDER BY 1`)
  expect(rows.map((row) => row.column_name)).toEqual(['code', 'id'])
  expect((await db.execute(sql`SELECT to_regclass('oauth_tokens') AS tokens`)).rows).toEqual([{ tokens: null }])
})

describe('oauthProviderMigrationSql', () => {
  it('adds nullable authorization-principal columns idempotently for legacy codes', async () => {
    const db = createPgliteClient({ schema: oauthProviderSchema })
    await db.execute(LEGACY_OAUTH_CODES)

    const ddl = oauthProviderMigrationSql()
    expect(ddl.match(/ALTER TABLE/gu)).toHaveLength(1)
    expect(ddl).toContain('ADD COLUMN IF NOT EXISTS subject_id text')
    expect(ddl).toContain('ADD COLUMN IF NOT EXISTS tenant_id text')
    await db.execute(ddl)
    await db.execute(ddl)
    await db.execute(sql`
      INSERT INTO oauth_codes (
        id, client_id, redirect_uri, scope, code_challenge, code_challenge_method,
        code_hash, created_at, expires_at
      ) VALUES (
        'legacy-code', 'legacy-client', 'https://example.test/callback', 'read', 'challenge', 'S256',
        'hash', NOW(), NOW() + INTERVAL '5 minutes'
      )
    `)

    const [legacyCode] = await db
      .select({ subjectId: oauthCodes.subjectId, tenantId: oauthCodes.tenantId })
      .from(oauthCodes)
      .limit(1)

    expect(legacyCode).toEqual({ subjectId: null, tenantId: null })
  })
})
