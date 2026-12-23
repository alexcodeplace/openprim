import { sql } from 'drizzle-orm'
import type { Actor } from '@openprim/commerce-orders'
import type { Querier } from '@openprim/db'
import { DownloadNotFoundError } from '../errors.js'
import { assertDownloadNotRefunded } from '../refunds.js'
import type { StorageAdapter } from '../seams.js'
import type { FulfillmentSchema } from '../schema.js'
import { assertUuid, ownerKeyOf } from '../types.js'

export const DOWNLOAD_TTL_SECONDS = 3600

type SqlRow = Record<string, unknown>

function firstRow(res: unknown): SqlRow | undefined {
  const rows = (Array.isArray(res) ? res : (res as { rows?: SqlRow[] }).rows) ?? []
  return rows[0]
}

/**
 * A link to a download, for its owner. One whose money went back to the buyer is refused with `DownloadRefundedError`. Pass
 * `allowRefunded` if your buyers may keep it. Links from before the refund work until they expire.
 */
export async function issueDownloadToken(
  q: Querier<FulfillmentSchema>,
  grantId: string,
  requester: Actor | { guestEmail: string },
  storage: StorageAdapter,
  options: { allowRefunded?: boolean } = {},
): Promise<{ url: string; expiresAt?: Date }> {
  assertUuid(grantId, 'grantId')

  const reqKey = ownerKeyOf(requester)

  const grantRes = await q.execute(sql`
    SELECT order_id, item_id, owner_key, blob_key
    FROM access_grant
    WHERE id = ${grantId}::uuid
  `)
  const grant = firstRow(grantRes)

  if (!grant || String(grant.owner_key) !== reqKey) {
    throw new DownloadNotFoundError(grantId)
  }
  if (options.allowRefunded !== true) {
    await assertDownloadNotRefunded(q, { id: grantId, orderId: String(grant.order_id), itemId: String(grant.item_id) })
  }

  return storage.signedUrl(String(grant.blob_key), DOWNLOAD_TTL_SECONDS)
}
