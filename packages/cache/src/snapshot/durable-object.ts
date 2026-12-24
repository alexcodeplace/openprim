import type { DurableObjectStorage, DurableObjectTransaction } from '@cloudflare/workers-types'
import type { SnapshotEntry, SnapshotStore } from '../snapshot.js'
import { assertEntries, assertNames, replaces } from './entries.js'

/** What the storage holds under one key. */
type StoredSnapshot = Pick<SnapshotEntry, 'at' | 'value'>

const KEY_PREFIX = 'openprim:snapshot:'
/** The most keys one `get` or `put` takes: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ */
const KEYS_PER_CALL = 128

/**
 * Snapshot store on a Durable Object's own storage, for use inside the object: pass `ctx.storage`. It works on SQLite-backed
 * and key-value-backed objects and uses only keys that start with `openprim:snapshot:`.
 *
 * Each call is one storage transaction. That makes it atomic for any number of names, although the storage takes them in groups;
 * undoes the groups already written when a later one fails; and holds back other calls from inside the same object, which the
 * object's input gate does not.
 */
export function durableObjectSnapshots(storage: Pick<DurableObjectStorage, 'transaction'>): SnapshotStore {
  return {
    async keep(entries) {
      assertEntries(entries)
      return storage.transaction(async (txn) => {
        const stored = await load(txn, entries.map(({ name }) => name))
        const kept = entries.filter((entry) => replaces(stored.get(entry.name), entry))
        for (const group of inGroups(kept)) {
          await txn.put<StoredSnapshot>(Object.fromEntries(group.map(({ name, at, value }) => [KEY_PREFIX + name, { at, value }])))
        }
        return kept.map(({ name }) => name)
      })
    },

    async read(names) {
      assertNames(names)
      const stored = await storage.transaction((txn) => load(txn, names))
      return Array.from(stored, ([name, { at, value }]) => ({ name, at, value }))
    },
  }
}

async function load(txn: DurableObjectTransaction, names: readonly string[]): Promise<Map<string, StoredSnapshot>> {
  const stored = new Map<string, StoredSnapshot>()
  for (const group of inGroups(names)) {
    const found = await txn.get<StoredSnapshot>(group.map((name) => KEY_PREFIX + name))
    for (const [key, snapshot] of found) stored.set(key.slice(KEY_PREFIX.length), snapshot)
  }
  return stored
}

function inGroups<T>(items: readonly T[]): T[][] {
  const groups: T[][] = []
  for (let start = 0; start < items.length; start += KEYS_PER_CALL) groups.push(items.slice(start, start + KEYS_PER_CALL))
  return groups
}
