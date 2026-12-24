import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { copyProgramRewardPolicy, freezeProgramConversion, reconcileProgramConversion, getProgramConversion, type ProgramConversionView } from '../conversions.js'
import { welcomeGrant, freezeSignupReferralConversion } from '../welcome.js'
import { purchaseSession, purchaseProgram, purchaseProgramBudget, type PurchaseDbSchema } from './schema.js'
import { type Actor, system } from '@openprim/util/actor'
import type { PurchaseAttributionFacts, PurchaseComposition, PurchaseProgramResults, PurchaseProgramResultsView } from './types.js'
import { lockSession, snapshot, type SessionRow } from './rows.js'
import { programReader } from './sources.js'
import { composition } from './config.js'
import { PurchaseError, integrity, invalid, safely } from './errors.js'
import * as v from './validate.js'

/** Only the existing affiliate owners interpret visitor/signup evidence and freeze a beneficiary. */
export async function freezePrograms<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, row: SessionRow,
  attribution: PurchaseAttributionFacts): Promise<void> {
  integrity(row.orderId !== null && row.state === 'preparing')
  const programs = await tx.select().from(purchaseProgram).where(eq(purchaseProgram.purchaseId, row.id))
  for (const program of programs) {
    let hasSignup = false
    if (program.source === 'signup') {
      const [grant] = await tx.select().from(welcomeGrant).where(and(eq(welcomeGrant.userId, row.buyerUserId), eq(welcomeGrant.programKey, program.programKey))).limit(1)
      if (grant && grant.currency === row.currency) {
        const policy = copyProgramRewardPolicy(grant.policy.reward)
        integrity(policy.programKey === program.programKey && policy.currency === row.currency)
        const [saved] = await tx.update(purchaseProgram).set({ policy }).where(and(eq(purchaseProgram.purchaseId, row.id),
          eq(purchaseProgram.programKey, program.programKey))).returning({ policy: purchaseProgram.policy })
        integrity(saved !== undefined && v.serialize(copyProgramRewardPolicy(saved.policy)) === v.serialize(policy))
        hasSignup = true
      }
    }
    const allocations = await tx.select().from(purchaseProgramBudget).where(and(eq(purchaseProgramBudget.purchaseId, row.id), eq(purchaseProgramBudget.programKey, program.programKey)))
    const budgets = new Map(allocations.map(item => [item.variantId, item.amountMinor]))
    const bridge = { source: programReader(deps), commission: {
      resolve(input: Parameters<typeof deps.commission.resolve>[0]): bigint {
        const budget = input.context.lineId === undefined ? undefined : budgets.get(input.context.lineId)
        if (input.context.programKey !== program.programKey || budget === undefined) throw new PurchaseError('PURCHASE_INTEGRITY')
        const result = deps.commission.resolve(input)
        if (typeof result !== 'bigint' || result < 0n || result > budget) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'rewardBudget')
        return result
      },
    } }
    const conversion: ProgramConversionView = hasSignup
      ? await freezeSignupReferralConversion<S>(tx, bridge, { userId: row.buyerUserId, capabilities: [] }, { checkoutId: row.orderId, buyerUserId: row.buyerUserId, programKey: program.programKey })
      : await freezeProgramConversion<S>(tx, bridge, { checkoutId: row.orderId, buyerUserId: row.buyerUserId,
        receiptId: program.source === 'receipt' ? attribution.receipts.find(item => item.programKey === program.programKey)?.receiptId ?? null : null,
        visitorRef: attribution.visitorRef, policy: program.policy })
    integrity(conversion.checkoutId === row.orderId && conversion.programKey === program.programKey && conversion.currency === row.currency)
    const [updated] = await tx.update(purchaseProgram).set({ conversionId: conversion.id }).where(and(
      eq(purchaseProgram.purchaseId, row.id), eq(purchaseProgram.programKey, program.programKey))).returning({ id: purchaseProgram.conversionId })
    integrity(updated?.id === conversion.id)
  }
}
/** Reconciliation reads original paid/refund/confirmation facts and invokes the existing reward/account engine. */
export async function reconcilePurchasePrograms<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, purchaseId: string): Promise<PurchaseProgramResults> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId'), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id)
    const source = await snapshot(scoped, row)
    integrity(row.orderId !== null)
    const conversions = []
    const { fraudHost, fraudConfig } = deps
    for (const program of source.programs) {
      integrity(program.conversionId !== null)
      if (!fraudHost || !fraudConfig) invalid(fraudHost ? 'fraudConfig' : 'fraudHost')
      conversions.push(await reconcileProgramConversion<S>(scoped, { source: programReader(deps), fraudHost, fraudConfig },
        { conversionId: program.conversionId, checkoutId: row.orderId, buyerUserId: row.buyerUserId }))
    }
    return { purchaseId: row.id, conversions }
  }))
}
export async function getPurchaseProgramResults<S extends PurchaseDbSchema>(q: Querier<S>, actorValue: Actor, purchaseId: string): Promise<PurchaseProgramResultsView | null> {
  const actor = v.actor(actorValue), id = v.uuid(purchaseId, 'purchaseId')
  return safely(async () => {
    const [row] = await q.select().from(purchaseSession).where(and(eq(purchaseSession.id, id),
      actor.isAdmin ? undefined : eq(purchaseSession.buyerUserId, actor.userId))).limit(1)
    if (!row) return null
    if (row.state === 'preparing') throw new PurchaseError('PURCHASE_INTEGRITY')
    const source = await snapshot(q, row)
    const conversions = []
    for (const program of source.programs) {
      integrity(program.conversionId !== null)
      const value = await getProgramConversion(q, actor.isAdmin ? system : actor, program.conversionId)
      integrity(value !== null && value.checkoutId === row.orderId && value.programKey === program.programKey)
      conversions.push(value)
    }
    return { purchaseId: id, conversions }
  })
}
