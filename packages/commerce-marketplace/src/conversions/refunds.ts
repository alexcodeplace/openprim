import { and, asc, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { ProgramConversionError } from './errors.js'
import type { ConversionRow } from './rows.js'
import { programConversionLine } from './tables.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ProgramPurchaseFacts } from './types.js'

/** Cumulative targets are rounded once from each original line, never from successive refund deltas. */
export async function synchronizeRefundLines<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, conversion: ConversionRow, facts: ProgramPurchaseFacts): Promise<bigint> {
  const rows = await tx.select().from(programConversionLine).where(eq(programConversionLine.conversionId, conversion.id)).orderBy(asc(programConversionLine.position))
  if (rows.length !== facts.lines.length || rows.reduce((sum, row) => sum + row.nominalMinor, 0n) !== conversion.nominalMinor
    || rows.reduce((sum, row) => sum + row.refundTargetMinor, 0n) !== conversion.refundTargetMinor) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  let total = 0n
  for (const [position, row] of rows.entries()) {
    const source = facts.lines[position]!
    if (row.position !== position || row.lineId !== source.lineId || row.netMinor !== source.netMinor
      || row.productId !== (source.productId ?? null) || row.vendorId !== source.vendorId || row.vendorOwnerUserId !== source.vendorOwnerUserId) {
      throw new ProgramConversionError('CONVERSION_INTEGRITY')
    }
    // After a refund that failed at the bank, the buyer still waits for the money, so the reward stays taken back.
    if (source.refundedNetMinor <= row.refundedNetMinor) { total += row.refundTargetMinor; continue }
    const target = row.netMinor === 0n ? 0n : row.nominalMinor * source.refundedNetMinor / row.netMinor
    total += target
    const [updated] = await tx.update(programConversionLine).set({ refundedNetMinor: source.refundedNetMinor, refundTargetMinor: target })
      .where(and(eq(programConversionLine.conversionId, conversion.id), eq(programConversionLine.lineId, row.lineId), eq(programConversionLine.refundedNetMinor, row.refundedNetMinor)))
      .returning({ lineId: programConversionLine.lineId })
    if (!updated) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  }
  if (total > conversion.nominalMinor || total < conversion.refundTargetMinor) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  return total
}
