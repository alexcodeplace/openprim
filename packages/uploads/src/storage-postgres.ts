import { and, eq, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { ObjectStorageAdapter, ListOptions } from './storage.js'
import { uploadStorageObjects, type PostgresStorageSchema } from './storage-postgres/schema.js'
import { sha256 } from '@openprim/util/crypto'
import * as v from './storage-postgres/values.js'

export { uploadStorageObjects, postgresStorageSchema } from './storage-postgres/schema.js'
export type { PostgresStorageSchema } from './storage-postgres/schema.js'
export { pushPostgresStorageSchema } from './storage-postgres/migrate.js'
export interface PostgresStorageOptions { namespace: string; maxObjectBytes: number }
const metadataFields = { key: uploadStorageObjects.key, size: uploadStorageObjects.size, etag: uploadStorageObjects.etag,
  contentType: uploadStorageObjects.contentType, customMetadata: uploadStorageObjects.customMetadata, uploadedAt: uploadStorageObjects.uploadedAt }
function listInput(input: ListOptions | undefined) {
  const value = input === undefined ? {} : v.object(input, 3)
  if (Object.keys(value).some(key => !['prefix', 'cursor', 'limit'].includes(key))) v.invalid()
  const prefix = value.prefix === undefined ? '' : v.text(value.prefix, 512, true)
  const cursor = value.cursor === undefined ? undefined : v.key(value.cursor)
  if (cursor !== undefined && !cursor.startsWith(prefix)) v.invalid()
  return { prefix, cursor, limit: value.limit === undefined ? 100 : v.integer(value.limit, 1000, 1) }
}
/** An optional persistent backend for bounded objects. Host upload/visibility rights stay outside. */
export function createPostgresStorage<S extends PostgresStorageSchema>(q: Querier<S>, options: PostgresStorageOptions): ObjectStorageAdapter {
  const input = v.object(options, 2)
  if (Object.keys(input).some(key => !['namespace', 'maxObjectBytes'].includes(key))) v.invalid()
  const namespace = v.text(input.namespace, 64), maxObjectBytes = v.integer(input.maxObjectBytes, v.MAX_OBJECT_BYTES, 1)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(namespace)) v.invalid()
  const identity = (key: string) => and(eq(uploadStorageObjects.namespace, namespace), eq(uploadStorageObjects.key, key))
  return {
    put(key, source, options) { return v.safely(async () => {
      const capturedKey = v.key(key), capturedOptions = v.putOptions(options)
      const bytes = await v.body(source, maxObjectBytes), etag = await sha256(bytes)
      const [saved] = await q.insert(uploadStorageObjects).values({ namespace, key: capturedKey, body: bytes, size: bytes.length, etag,
        contentType: capturedOptions.contentType ?? null, cacheControl: capturedOptions.cacheControl ?? null,
        customMetadata: capturedOptions.customMetadata ?? {} }).onConflictDoUpdate({ target: [uploadStorageObjects.namespace, uploadStorageObjects.key], set: {
          body: sql`excluded.body`, size: sql`excluded.size`, etag: sql`excluded.etag`, contentType: sql`excluded.content_type`,
          cacheControl: sql`excluded.cache_control`, customMetadata: sql`excluded.custom_metadata`, uploadedAt: sql`clock_timestamp()`,
        } }).returning(metadataFields)
      if (!saved) v.invalid('STORAGE_INTEGRITY')
      const result = v.head(saved)
      if (result.key !== capturedKey || result.size !== bytes.length || result.etag !== etag) v.invalid('STORAGE_INTEGRITY')
      return { key: result.key, size: result.size, etag: result.etag }
    }) },
    get(key) { return v.safely(async () => {
      const capturedKey = v.key(key)
      const [row] = await q.select().from(uploadStorageObjects).where(identity(capturedKey)).limit(1)
      if (!row) return null
      const metadata = v.head(row), bytes = v.binary(row.body)
      if (metadata.key !== capturedKey || bytes.length !== metadata.size || await sha256(bytes) !== metadata.etag) v.invalid('STORAGE_INTEGRITY')
      return { ...metadata, body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } }) }
    }) },
    head(key) { return v.safely(async () => {
      const capturedKey = v.key(key)
      const [row] = await q.select(metadataFields).from(uploadStorageObjects).where(identity(capturedKey)).limit(1)
      if (!row) return null
      const metadata = v.head(row)
      if (metadata.key !== capturedKey) v.invalid('STORAGE_INTEGRITY')
      return metadata
    }) },
    delete(key) { return v.safely(async () => {
      const capturedKey = v.key(key)
      await q.delete(uploadStorageObjects).where(identity(capturedKey))
    }) },
    list(options) { return v.safely(async () => {
      const input = listInput(options)
      const rows = await q.select(metadataFields).from(uploadStorageObjects).where(and(eq(uploadStorageObjects.namespace, namespace),
        sql`left(${uploadStorageObjects.key}, length(${input.prefix})) = ${input.prefix}`,
        input.cursor === undefined ? undefined : sql`${uploadStorageObjects.key} COLLATE "C" > ${input.cursor} COLLATE "C"`,
      )).orderBy(sql`${uploadStorageObjects.key} COLLATE "C" ASC`).limit(input.limit + 1)
      const selected = rows.slice(0, input.limit).map(v.head), last = selected.at(-1)
      if (selected.some(row => !row.key.startsWith(input.prefix))) v.invalid('STORAGE_INTEGRITY')
      return { objects: selected, ...(rows.length > input.limit && last ? { cursor: last.key } : {}) }
    }) },
  }
}
