/** What to give back when somebody is suspended before their month is over. */
import { idempotencyKey } from '@openprim/billing'

export type RefundIntent = {
  /** The same for every try, so that they get it once. */
  key: string
  /** In the smallest unit: `1250n` is 12.50 USD. */
  amount: bigint
}

export function prorationRefundIntent(tenantId: string, memberId: string, amount: bigint): RefundIntent {
  return { key: idempotencyKey(['refund', tenantId, memberId]), amount }
}
