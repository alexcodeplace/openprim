/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers'
import type { SnapshotEntry, SnapshotStore } from '../../src/snapshot.js'
import { durableObjectSnapshots } from '../../src/snapshot/durable-object.js'

/** The Worker that vitest.cloudflare.config.ts runs: the README's object, on both kinds of storage. */
class SnapshotObject extends DurableObject implements SnapshotStore {
  private readonly snapshots = durableObjectSnapshots(this.ctx.storage)

  keep(entries: readonly SnapshotEntry[]) {
    return this.snapshots.keep(entries)
  }

  read(names: readonly string[]) {
    return this.snapshots.read(names)
  }
}

export class SqliteSnapshotObject extends SnapshotObject {}
export class KeyValueSnapshotObject extends SnapshotObject {}

declare global {
  namespace Cloudflare {
    interface Env {
      SQLITE: DurableObjectNamespace<SqliteSnapshotObject>
      KEY_VALUE: DurableObjectNamespace<KeyValueSnapshotObject>
    }
  }
}

export default {
  fetch: () => new Response(null, { status: 404 }),
}
