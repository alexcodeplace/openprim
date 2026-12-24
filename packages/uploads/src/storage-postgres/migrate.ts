import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { PostgresStorageSchema } from './schema.js'
import { safely } from './values.js'

/** Explicit known native schema setup; factories never migrate a host database. */
export async function pushPostgresStorageSchema<S extends PostgresStorageSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS upload_storage_object (
      namespace text NOT NULL, key text NOT NULL, body bytea NOT NULL, size integer NOT NULL, etag text NOT NULL,
      content_type text, cache_control text, custom_metadata jsonb NOT NULL DEFAULT '{}', uploaded_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(namespace,key),
      CONSTRAINT upload_storage_object_identity_ck CHECK(namespace ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' AND length(key) BETWEEN 1 AND 512 AND octet_length(key)<=2048),
      CONSTRAINT upload_storage_object_bytes_ck CHECK(size BETWEEN 0 AND 16777216 AND octet_length(body)=size AND etag ~ '^[a-f0-9]{64}$'),
      CONSTRAINT upload_storage_object_headers_ck CHECK((content_type IS NULL OR length(content_type) BETWEEN 1 AND 256) AND (cache_control IS NULL OR length(cache_control) BETWEEN 1 AND 512)),
      CONSTRAINT upload_storage_object_metadata_ck CHECK(jsonb_typeof(custom_metadata)='object' AND octet_length(custom_metadata::text)<=16384 AND NOT jsonb_path_exists(custom_metadata, '$.* ? (@.type() != "string")'))
    )`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS upload_storage_object_cursor_idx ON upload_storage_object(namespace,key COLLATE "C")`))
  })
}
