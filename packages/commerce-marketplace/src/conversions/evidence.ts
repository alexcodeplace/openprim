import { and, countDistinct, eq, gte, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { FraudContextError, type ProgramEarnCtx } from '@openprim/affiliate/fraud'
import type { ConversionRow } from './rows.js'
import type { ProgramConversionsSchema } from './schema.js'
import { programConversion } from './tables.js'

/** What the fraud checks of commerce partners ask about a purchase, answered from what was saved before the payment. */
export function conversionEvidence<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, row: ConversionRow): Pick<ProgramEarnCtx, 'evidence' | 'countBuyersWithIp'> {
  return {
    async evidence() {
      const { ipHash, attributedAt } = row
      if (typeof ipHash !== 'string' || !/^[a-f0-9]{16}$/.test(ipHash) || !(attributedAt instanceof Date) || !Number.isFinite(attributedAt.getTime())) {
        throw new FraudContextError('programConversion')
      }
      return { ipHash, attributedAt: new Date(attributedAt) }
    },
    async countBuyersWithIp(ipHash, windowHours) {
      const [found] = await tx.select({ buyers: countDistinct(programConversion.buyerUserId) }).from(programConversion)
        .where(and(eq(programConversion.ipHash, ipHash), gte(programConversion.attributedAt, sql`NOW() - (INTERVAL '1 hour' * ${windowHours})`)))
      if (!found || !Number.isSafeInteger(found.buyers)) throw new FraudContextError('count')
      return found.buyers
    },
  }
}
