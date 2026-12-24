import { and, asc, desc, eq, gt, inArray, lt, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import type { Caller } from '../caller.js'
import { ProgramConversionError, safely } from './errors.js'
import { conversionView } from './rows.js'
import { programConversion } from './tables.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ListProgramConversionsInput, ProgramConversion, ProgramConversionPage, ProgramConversionView, ProgramConversionWorkInput, ProgramConversionWorkPage } from './types.js'
import * as validate from './validate.js'

/** Buyers and partners learn that a reward is held, and not which signals fired or how they were judged. */
function withoutSignals(actor: Caller, view: ProgramConversion): ProgramConversion {
  if (actor.isAdmin) return view
  const held = view.reason === 'FRAUD_BLOCK' || view.reason === 'FRAUD_CONFIG_MISSING'
  return { ...view, signalCodes: [], reason: held ? 'FRAUD_HOLD' : view.reason }
}
/** The buyer learns how a reward stands, and not whose it is or how much it is. */
export function viewFor(actor: Caller, conversion: ProgramConversion): ProgramConversionView {
  const view = withoutSignals(actor, conversion)
  if (actor.isAdmin || view.beneficiaryUserId === actor.userId) return view
  return { id: view.id, checkoutId: view.checkoutId, programKey: view.programKey, kind: view.kind, state: view.state, currency: view.currency,
    reason: view.reason, signalCodes: view.signalCodes, matureAt: view.matureAt, withdrawableAt: view.withdrawableAt, createdAt: view.createdAt }
}
export async function getProgramConversion<S extends ProgramConversionsSchema>(q: Querier<S>, actorInput: Actor, conversionId: string): Promise<ProgramConversionView | null> {
  const actor = validate.actor(actorInput), id = validate.uuid(conversionId, 'conversionId')
  return safely(async () => {
    const [row] = await q.select().from(programConversion).where(and(eq(programConversion.id, id), actor.isAdmin ? undefined
      : or(eq(programConversion.buyerUserId, actor.userId), eq(programConversion.beneficiaryUserId, actor.userId)))).limit(1)
    return row ? viewFor(actor, conversionView(row)) : null
  })
}
export async function listProgramConversions<S extends ProgramConversionsSchema>(q: Querier<S>, actorInput: Actor, input: ListProgramConversionsInput): Promise<ProgramConversionPage> {
  const actor = validate.actor(actorInput)
  validate.object(input, 'input')
  const ownerId = validate.uuid(input.ownerUserId, 'ownerUserId')
  if (!actor.isAdmin && actor.userId !== ownerId) throw new ProgramConversionError('CONVERSION_NOT_FOUND')
  const programKey = input.programKey === undefined ? undefined : validate.programKey(input.programKey)
  const limit = validate.integer(input.limit, 'limit', 100), cursor = validate.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select().from(programConversion).where(and(eq(programConversion.beneficiaryUserId, ownerId),
      programKey === undefined ? undefined : eq(programConversion.programKey, programKey),
      cursor === undefined ? undefined : or(lt(programConversion.createdAt, cursor.createdAt), and(eq(programConversion.createdAt, cursor.createdAt), lt(programConversion.id, cursor.id))),
    )).orderBy(desc(programConversion.createdAt), desc(programConversion.id)).limit(limit + 1)
    const items = rows.slice(0, limit).map(row => withoutSignals(actor, conversionView(row))), last = items.at(-1)
    return { items, nextCursor: rows.length > limit && last ? { createdAt: new Date(last.createdAt), id: last.id } : null }
  })
}
/** Service-only bounded work selection. The host jobs boundary authorizes access; this read moves no value. */
export async function listProgramConversionsForReconciliation<S extends ProgramConversionsSchema>(q: Querier<S>, input: ProgramConversionWorkInput): Promise<ProgramConversionWorkPage> {
  validate.object(input, 'input')
  const limit = validate.integer(input.limit, 'limit', 100), cursor = validate.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select({ id: programConversion.id, checkoutId: programConversion.checkoutId,
      buyerUserId: programConversion.buyerUserId, createdAt: programConversion.createdAt }).from(programConversion).where(and(
      inArray(programConversion.state, ['frozen', 'waiting', 'held', 'credited']),
      cursor === undefined ? undefined : or(gt(programConversion.createdAt, cursor.createdAt), and(eq(programConversion.createdAt, cursor.createdAt), gt(programConversion.id, cursor.id))),
    )).orderBy(asc(programConversion.createdAt), asc(programConversion.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    return { items: selected.map(row => ({ conversionId: row.id, checkoutId: row.checkoutId, buyerUserId: row.buyerUserId })),
      nextCursor: rows.length > limit && last ? { createdAt: new Date(last.createdAt), id: last.id } : null }
  })
}
