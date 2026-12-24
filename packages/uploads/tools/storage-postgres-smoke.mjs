import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { postgresStorage, postgresStorageSchema, pushPostgresStorageSchema } from '@openprim/uploads/storage-postgres'
import { isStorageError } from '@openprim/uploads/storage'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(postgresStorageSchema, pushPostgresStorageSchema)
const { db, pool } = harness
const options = { namespace: 'public-proof', maxObjectBytes: 2048 }
const store = postgresStorage(db, options)
const data = async (storage, key) => {
  const object = await storage.get(key)
  return object === null ? null : new Uint8Array(await new Response(object.body).arrayBuffer())
}
try {
  const original = new Uint8Array([0, 1, 127, 128, 254, 255])
  const saved = await store.put('durable/image', original, { contentType: 'image/png', customMetadata: { source: 'first' } })
  assert.equal(saved.size, original.length)
  assert.deepEqual(await data(postgresStorage(db, options), 'durable/image'), original)
  assert.equal(await postgresStorage(db, { ...options, namespace: 'foreign' }).get('durable/image'), null)
  await assert.rejects(db.transaction(async tx => {
    const atomic = postgresStorage(tx, options)
    await atomic.put('rolled-back', original)
    assert.deepEqual(await data(atomic, 'rolled-back'), original)
    assert.equal(await store.get('rolled-back'), null)
    throw new Error('deliberate original rollback')
  }), /deliberate original rollback/)
  assert.equal(await store.get('rolled-back'), null)

  const connections = [], pending = []
  let locked = false
  try {
    const blocker = await pool.connect(); connections.push(blocker)
    await blocker.query('BEGIN'); locked = true
    await blocker.query('SELECT key FROM upload_storage_object WHERE namespace=$1 AND key=$2 FOR UPDATE', [options.namespace, 'durable/image'])
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, pids = []
    for (const [label, bytes] of [['A', new Uint8Array([3,4,5])], ['B', new Uint8Array([6,7,8,9])]]) {
      const client = await pool.connect(); connections.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const competing = postgresStorage(drizzle(client, { schema: postgresStorageSchema }), options)
      pending.push(competing.put('durable/image', bytes, { customMetadata: { source: label } }).then(value => ({ value }), error => ({ error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, 3)
    let observed = false
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      const waiters = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
        SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
      ) SELECT count(DISTINCT root)::integer AS n FROM waits WHERE pid=$2`, [pids, blockerPid])
      if (waiters.rows[0].n === 2) { observed = true; break }
      await delay(10)
    }
    assert.equal(observed, true, 'Both actual writer connections must wait on the original stored object')
    await blocker.query('COMMIT'); locked = false
    for (const result of await Promise.all(pending)) assert.equal(result.error, undefined)
    const current = await store.get('durable/image')
    const actual = new Uint8Array(await new Response(current.body).arrayBuffer())
    assert.deepEqual(actual, current.customMetadata.source === 'A' ? new Uint8Array([3,4,5]) : new Uint8Array([6,7,8,9]))
    assert.equal(current.size, actual.length)
  } finally {
    if (locked) await connections[0].query('ROLLBACK')
    await Promise.allSettled(pending)
    for (const client of connections) client.release()
  }
  await store.put('literal%/1', original); await store.put('literal_/1', original)
  assert.deepEqual((await store.list({ prefix: 'literal%' })).objects.map(item => item.key), ['literal%/1'])
  assert.deepEqual((await store.list({ prefix: 'literal_' })).objects.map(item => item.key), ['literal_/1'])
  await assert.rejects(store.put('bad', new Uint8Array(2049)), isStorageError)
  assert.equal(await store.get('bad'), null)
  await store.delete('durable/image'); await store.delete('durable/image')
  assert.equal(await store.get('durable/image'), null)
  console.log('SMOKE PASS: uploads PostgreSQL public object storage, exact binary persistence and namespace isolation, caller rollback, two observed contending upserts with atomic metadata/bytes, literal prefixes and no presign claims')
} finally { await harness.stop() }
