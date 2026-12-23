import type { DedupStore } from './index.js'

/** Remembers IDs as the SQL in the documentation of `DedupStore` does. `expire` is the end of the time a claim lasts. */
export function memoryDedupStore(): DedupStore & { expire: () => void; processed: () => string[] } {
  const rows = new Map<string, { token: string | null; processed: boolean }>()
  return {
    async claim(id, token) {
      const row = rows.get(id)
      if (row?.processed) return 'processed'
      if (row?.token) return 'in_flight'
      rows.set(id, { token, processed: false })
      return 'won'
    },
    async markProcessed(id) { rows.set(id, { token: null, processed: true }) },
    async releaseClaim(id, token) { if (rows.get(id)?.token === token) rows.delete(id) },
    expire: () => { for (const row of rows.values()) row.token = null },
    processed: () => [...rows].filter(([, row]) => row.processed).map(([id]) => id),
  }
}
