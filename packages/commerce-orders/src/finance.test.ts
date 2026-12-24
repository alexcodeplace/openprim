import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { idempotencyKey } from '@openprim/billing'
import { ledgerEntries } from '@openprim/ledger'
import { pushAccountsSchema, openAccount, creditAccount, reserveAccountFunds, getAccountBalance,
  restoreAccountFunds, setAccountStatus } from '@openprim/ledger/accounts'
import { system } from '@openprim/util/actor'
import { createOrder } from './create-order.js'
import { claimForCharge } from './claim-for-charge.js'
import { pushSchema } from './migrate.js'
import { order, orderLine, refundIntent } from './schema.js'
import { executeRefund } from './returns/execute-refund.js'
import { reconcileStuckRefunds } from './returns/reconcile-stuck-refunds.js'
import { refundedUnits } from './returns/refunded-lines.js'
import type { NewOrder } from './types.js'
import {
  bindOrderFinance, recordOrderPayment, getOrderFinance, requestOrderRefund, claimOrderRefundDispatch,
  recordOrderRefundOutcome, getOrderRefund, listUnresolvedOrderRefunds, pushOrderFinanceSchema,
  OrderFinanceError, isOrderFinanceError, orderFinanceSchema, orderFinance, orderFinanceItem,
  type BindOrderFinanceInput, type OrderPaymentEvidence, type OrderFinanceRefund,
} from './finance.js'

const BUYER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SKU_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SKU_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const admin = { userId: OTHER, capabilities: ['orders.manage'] }
const vendorA = { userId: OTHER, capabilities: [], vendorId: 'seller-a' }
const rate = { basisPoints: 1000, jurisdiction: 'configured-test-region', ruleRef: 'fixture-rule-v1' }
let db: ReturnType<typeof createPgliteClient<typeof orderFinanceSchema>>
function request(key = 'funded-order'): NewOrder {
  return { idempotencyKey: key, buyerRef: { userId: BUYER }, currency: 'USD', priceMode: 'exclusive',
    subtotal: 1500n, shipping: 100n, tax: 160n, discount: 100n, total: 1660n,
    lines: [
      { variantId: SKU_A, kind: 'physical', qty: 1, unitPrice: 1000n, lineTotal: 1000n, currency: 'USD', vendorId: 'seller-a' },
      { variantId: SKU_B, kind: 'physical', qty: 1, unitPrice: 500n, lineTotal: 500n, currency: 'USD', vendorId: 'seller-b' },
    ], splits: [
      { vendorId: 'seller-a', amount: 900n, funder: 'vendor' },
      { vendorId: 'seller-b', amount: 400n, funder: 'vendor' },
      { vendorId: null, amount: 360n, funder: 'platform' },
    ] }
}
async function fixture(creditMinor = 600n, key = 'funded-order', ownerRef = BUYER) {
  const created = await db.transaction(tx => createOrder(tx, request(key)))
  const credit = creditMinor === 0n ? null : await db.transaction(async tx => {
    const account = await openAccount(tx, { ownerRef, currency: 'USD', kind: 'credit', purpose: 'referral-credit' })
    await creditAccount(tx, { accountId: account.id, ownerRef, operationId: `seed-${key}`, amountMinor: 2000n,
      currency: 'USD', sourceType: 'test', sourceId: key, matureAt: new Date(0), withdrawableAt: null })
    const reservation = await reserveAccountFunds(tx, { accountId: account.id, ownerRef, operationId: `buy-${key}`,
      currency: 'USD', amountMinor: creditMinor, use: 'purchase' })
    return { accountId: account.id, ownerRef, reservationId: reservation.id, amountMinor: creditMinor }
  })
  const input: BindOrderFinanceInput = { orderId: created.id, chargeKey: `charge:${created.id}`,
    provider: creditMinor === created.total ? null : 'fixture', externalMinor: created.total - creditMinor, credit,
    items: [
      { id: 'goods-a', orderLineId: created.lines.find(line => line.variantId === SKU_A)!.id, vendorId: 'seller-a',
        originalNetMinor: 1000n, discountNetMinor: 100n, taxMinor: 100n, platformTaxMinor: 100n, vendorShareMinor: 800n, rewardBudgetMinor: 100n, rate: { ...rate, basisPoints: 1111 } },
      { id: 'goods-b', orderLineId: created.lines.find(line => line.variantId === SKU_B)!.id, vendorId: 'seller-b',
        originalNetMinor: 500n, discountNetMinor: 0n, taxMinor: 50n, platformTaxMinor: 50n, vendorShareMinor: 400n, rewardBudgetMinor: 50n, rate },
      { id: 'shipping-a', orderLineId: null, vendorId: 'seller-a', originalNetMinor: 100n, discountNetMinor: 0n,
        taxMinor: 10n, platformTaxMinor: 10n, vendorShareMinor: 100n, rewardBudgetMinor: 0n, rate },
    ] }
  const evidence: OrderPaymentEvidence = input.provider === null ? { kind: 'account', currency: 'USD' }
    : { kind: 'provider', provider: 'fixture', providerRef: `payment-${key}`, amountMinor: input.externalMinor, currency: 'USD', settledAt: new Date() }
  return { created, input, evidence, credit }
}
async function funded(creditMinor = 600n) {
  const context = await fixture(creditMinor)
  await db.transaction(tx => bindOrderFinance(tx, context.input))
  await db.transaction(tx => claimForCharge(tx, context.created.id))
  await db.transaction(tx => recordOrderPayment(tx, context.created.id, context.evidence))
  return context
}
const refundRequest = (orderId: string, operationId: string, itemId: string, amountMinor: bigint) =>
  db.transaction(tx => requestOrderRefund(tx, admin, { orderId, operationId, items: [{ itemId, amountMinor }] }))
async function execute(refund: OrderFinanceRefund, ref = 'refund-proof') {
  await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
  return db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, refund.externalMinor === 0n
    ? { kind: 'account' } : { kind: 'refunded', provider: 'fixture', providerRef: ref,
      amountMinor: refund.externalMinor, currency: refund.currency }))
}

beforeAll(async () => {
  db = createPgliteClient({ schema: orderFinanceSchema })
  await pushSchema(db)
  await pushAccountsSchema(db)
  await pushOrderFinanceSchema(db)
})
beforeEach(async () => { await db.execute(sql`TRUNCATE order_finance_refund_item, order_finance_refund,
  order_finance_item, order_finance, refund_intent, order_line, vendor_split, order_step, "order",
  ledger_account, ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting CASCADE`) })
afterAll(async () => { await db?.$client.close() })

describe('order finance', () => {
  it('binds conserved item, shipping and original cash/credit allocations without re-pricing', async () => {
    const { input, created } = await fixture()
    const finance = await db.transaction(tx => bindOrderFinance(tx, input))
    expect(finance).toMatchObject({ orderId: created.id, totalMinor: 1660n, creditMinor: 600n, externalMinor: 1060n, status: 'unpaid' })
    expect(finance.items.map(item => item.creditMinor)).toEqual([361n, 199n, 40n])
    expect(finance.items.map(item => item.externalMinor)).toEqual([639n, 351n, 70n])
    expect(finance.items.reduce((sum, item) => sum + item.totalMinor, 0n)).toBe(created.total)
    expect(finance.items[2]?.orderLineId).toBeNull()
    expect(await db.transaction(tx => bindOrderFinance(tx, input))).toEqual(finance)
    expect((await db.select().from(order).where(eq(order.id, created.id)))[0]?.financeManaged).toBe(true)
  })

  it('authorizes full finance reads only for an actual administrator', async () => {
    const { input, created } = await fixture()
    await db.transaction(tx => bindOrderFinance(tx, input))
    expect(await getOrderFinance(db, { userId: BUYER, capabilities: [] }, created.id)).toBeNull()
    expect(await getOrderFinance(db, vendorA, created.id)).toBeNull()
    expect(await getOrderFinance(db, system, created.id)).toHaveProperty('orderId', created.id)
    expect(await getOrderFinance(db, admin, crypto.randomUUID())).toBeNull()
    await expect(getOrderFinance(db, { userId: 'staff-1', capabilities: ['orders.manage'] }, created.id))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_INVALID_INPUT' })
  })

  it('copies and hashes source allocations before an await and rejects changed rebinding', async () => {
    const { input } = await fixture()
    const original = structuredClone(input)
    const finance = await db.transaction(tx => {
      const pending = bindOrderFinance(tx, input)
      input.items[0]!.rewardBudgetMinor = 999n
      input.externalMinor = 1n
      return pending
    })
    expect(finance.externalMinor).toBe(1060n)
    expect(finance.items[0]?.rewardBudgetMinor).toBe(100n)
    await expect(db.transaction(tx => bindOrderFinance(tx, input))).rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    expect(await db.transaction(tx => bindOrderFinance(tx, original))).toEqual(finance)
  })

  it('rejects foreign account principal and reuse of one purchase reservation for another order', async () => {
    const foreign = await fixture(600n, 'foreign', OTHER)
    await expect(db.transaction(tx => bindOrderFinance(tx, foreign.input))).rejects.toMatchObject({ code: 'ORDER_FINANCE_NOT_FOUND' })
    const own = await fixture(600n, 'own')
    await db.transaction(tx => bindOrderFinance(tx, own.input))
    const other = await fixture(0n, 'other')
    await expect(db.transaction(tx => bindOrderFinance(tx, { ...other.input, credit: own.credit, externalMinor: 1060n })))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    expect(await db.select().from(orderFinance)).toHaveLength(1)
  })

  it('rejects mismatched lines, sellers, conserved splits, tax and unsupported cash precision', async () => {
    const { input } = await fixture()
    const malformed = [
      { ...input, externalMinor: 1061n },
      { ...input, items: [...input.items, input.items[0]!] },
      { ...input, items: new Array(1) },
      { ...input, items: input.items.map((item, i) => i ? item : { ...item, vendorId: 'foreign-seller' }) },
      { ...input, items: input.items.map((item, i) => i ? item : { ...item, vendorShareMinor: 801n }) },
      { ...input, items: input.items.map((item, i) => i ? item : { ...item, rewardBudgetMinor: 101n }) },
      { ...input, items: input.items.map((item, i) => i ? item : { ...item, taxMinor: 101n }) },
      { ...input, externalMinor: 9007199254740992n },
    ]
    for (const candidate of malformed) await expect(db.transaction(tx => bindOrderFinance(tx, candidate))).rejects.toBeDefined()
    expect(await db.select().from(orderFinance)).toHaveLength(0)
  })

  it('settles exact provider evidence and consumes original credit only once even after account freeze', async () => {
    const { input, created, evidence, credit } = await fixture()
    await db.transaction(tx => bindOrderFinance(tx, input))
    await db.transaction(tx => claimForCharge(tx, created.id))
    await db.transaction(tx => setAccountStatus(tx, credit!, 'frozen'))
    const paid = await db.transaction(tx => recordOrderPayment(tx, created.id, evidence))
    expect(paid.status).toBe('paid')
    expect(await db.transaction(tx => recordOrderPayment(tx, created.id, evidence))).toEqual(paid)
    const account = await getAccountBalance(db, credit!)
    expect(account.maturedMinor).toBe(1400n)
    expect(account.lifetimeEarnedMinor).toBe(2000n)
    const cash = await db.select().from(ledgerEntries).where(eq(ledgerEntries.idempotencyKey, idempotencyKey(['charge', input.chargeKey])))
    expect(cash).toHaveLength(1)
    expect(cash[0]?.delta).toBe(1060n)
    expect((await db.select().from(order).where(eq(order.id, created.id)))[0]?.total).toBe(1660n)
  })

  it('requires exact amount, currency, provider and stable paid evidence', async () => {
    const { input, created, evidence } = await fixture()
    if (evidence.kind !== 'provider') throw new Error('Fixture provider expected')
    await db.transaction(tx => bindOrderFinance(tx, input))
    await db.transaction(tx => claimForCharge(tx, created.id))
    for (const patch of [{ amountMinor: 1061n }, { currency: 'EUR' }, { provider: 'other' }, { providerRef: '' }]) {
      await expect(db.transaction(tx => recordOrderPayment(tx, created.id, { ...evidence, ...patch }))).rejects.toBeDefined()
    }
    const paid = await db.transaction(tx => recordOrderPayment(tx, created.id, evidence))
    await expect(db.transaction(tx => recordOrderPayment(tx, created.id, { ...evidence, settledAt: new Date(evidence.settledAt.getTime() + 1) })))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    expect(await getOrderFinance(db, admin, created.id)).toEqual(paid)
  })

  it('does not accept a restored reservation or a conflicting cash journal as settlement', async () => {
    const { input, created, evidence, credit } = await fixture()
    await db.transaction(tx => bindOrderFinance(tx, input))
    await db.transaction(tx => claimForCharge(tx, created.id))
    await db.transaction(tx => restoreAccountFunds(tx, { ...credit!, operationId: 'external-cancel', amountMinor: 1n, currency: 'USD' }))
    await expect(db.transaction(tx => recordOrderPayment(tx, created.id, evidence))).rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    expect((await getOrderFinance(db, admin, created.id))?.status).toBe('unpaid')
    const cash = await fixture(0n, 'bad-key')
    await db.transaction(tx => bindOrderFinance(tx, cash.input))
    await db.transaction(tx => claimForCharge(tx, cash.created.id))
    await db.insert(ledgerEntries).values({ idempotencyKey: idempotencyKey(['charge', cash.input.chargeKey]), delta: 1n, currency: 'USD', reason: 'collision-fixture' })
    await expect(db.transaction(tx => recordOrderPayment(tx, cash.created.id, cash.evidence))).rejects.toMatchObject({ code: 'ORDER_FINANCE_INTEGRITY' })
    expect((await getOrderFinance(db, admin, cash.created.id))?.status).toBe('unpaid')
  })

  it('uses internal payment evidence for wholly credit-funded and free orders without zero cash entries', async () => {
    const context = await funded(1660n)
    expect((await getOrderFinance(db, admin, context.created.id))?.externalMinor).toBe(0n)
    expect((await db.select().from(ledgerEntries)).some(entry => entry.delta === 0n)).toBe(false)
    const free: NewOrder = { ...request('free'), subtotal: 0n, shipping: 0n, tax: 0n, discount: 0n, total: 0n,
      lines: [{ variantId: SKU_A, kind: 'digital', qty: 1, unitPrice: 0n, lineTotal: 0n, currency: 'USD', vendorId: null }],
      splits: [{ vendorId: null, amount: 0n, funder: 'platform' }] }
    const created = await db.transaction(tx => createOrder(tx, free))
    await db.transaction(tx => bindOrderFinance(tx, { orderId: created.id, chargeKey: `charge:${created.id}`, provider: null,
      externalMinor: 0n, credit: null, items: [{ id: 'free', orderLineId: created.lines[0]!.id, vendorId: null,
        originalNetMinor: 0n, discountNetMinor: 0n, taxMinor: 0n, platformTaxMinor: 0n, vendorShareMinor: 0n, rewardBudgetMinor: 0n, rate }] }))
    await db.transaction(tx => claimForCharge(tx, created.id))
    expect((await db.transaction(tx => recordOrderPayment(tx, created.id, { kind: 'account', currency: 'USD' }))).status).toBe('paid')
    expect((await db.select().from(ledgerEntries)).some(entry => entry.delta === 0n)).toBe(false)
  })

  it('caps refunds per component and authorizes every vendor branch before effects', async () => {
    const { created } = await funded()
    await expect(db.transaction(tx => requestOrderRefund(tx, vendorA, { orderId: created.id, operationId: 'foreign',
      items: [{ itemId: 'goods-b', amountMinor: 1n }] }))).rejects.toMatchObject({ code: 'ORDER_FINANCE_NOT_FOUND' })
    await expect(refundRequest(created.id, 'too-much', 'goods-a', 1001n)).rejects.toMatchObject({ code: 'ORDER_FINANCE_REFUND_EXCEEDS_ITEM' })
    expect(await db.select().from(refundIntent)).toHaveLength(0)
    const allowed = await db.transaction(tx => requestOrderRefund(tx, vendorA, { orderId: created.id, operationId: 'own',
      items: [{ itemId: 'goods-a', amountMinor: 1n }, { itemId: 'shipping-a', amountMinor: 1n }] }))
    expect(allowed.amountMinor).toBe(2n)
    expect(await getOrderRefund(db, { userId: BUYER, capabilities: [] }, allowed.id)).toEqual(allowed)
    expect(await getOrderRefund(db, { userId: crypto.randomUUID(), capabilities: [], vendorId: 'seller-b' }, allowed.id)).toBeNull()
    expect(await getOrderRefund(db, { userId: OTHER, capabilities: [] }, allowed.id)).toBeNull()
  })

  it('claims only one unresolved request and one dispatch without renewing source identity', async () => {
    const { created } = await funded()
    const refund = await refundRequest(created.id, 'one', 'goods-a', 100n)
    expect(await refundRequest(created.id, 'one', 'goods-a', 100n)).toEqual(refund)
    await expect(refundRequest(created.id, 'one', 'goods-a', 101n)).rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    await expect(refundRequest(created.id, 'two', 'goods-b', 1n)).rejects.toMatchObject({ code: 'ORDER_FINANCE_BUSY' })
    const dispatch = await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    expect(dispatch).toMatchObject({ id: refund.id, state: 'submitting', refundKey: `refund:${refund.id}` })
    expect(await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))).toBeNull()
    const work = await listUnresolvedOrderRefunds(db, { limit: 1 })
    expect(work.items).toEqual([{ refundId: refund.id, orderId: created.id, state: 'submitting' }])
  })

  it('retains pending and unknown capacity without restoring any buyer credit', async () => {
    const { created, credit } = await funded()
    const refund = await refundRequest(created.id, 'unknown', 'goods-a', 100n)
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    expect((await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'pending' }))).state).toBe('pending')
    expect((await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'unknown' }))).state).toBe('unknown')
    expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(1400n)
    expect((await db.select().from(refundIntent))[0]?.status).toBe('pending')
    await expect(refundRequest(created.id, 'other', 'goods-b', 1n)).rejects.toMatchObject({ code: 'ORDER_FINANCE_BUSY' })
  })

  it('restores exact original cash/credit through cumulative partial then full component refunds', async () => {
    const { created, credit, evidence } = await funded()
    const penny = await execute(await refundRequest(created.id, 'penny', 'goods-a', 1n))
    expect(penny).toMatchObject({ amountMinor: 1n, externalMinor: 0n, creditMinor: 1n, state: 'executed' })
    const restA = await execute(await refundRequest(created.id, 'rest-a', 'goods-a', 999n), 'cash-rest-a')
    expect(restA).toMatchObject({ externalMinor: 639n, creditMinor: 360n })
    const rest = await db.transaction(tx => requestOrderRefund(tx, admin, { orderId: created.id, operationId: 'remaining',
      items: [{ itemId: 'goods-b', amountMinor: 550n }, { itemId: 'shipping-a', amountMinor: 110n }] }))
    const completed = await execute(rest, 'cash-remaining')
    expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(2000n)
    expect((await getAccountBalance(db, credit!)).lifetimeEarnedMinor).toBe(2000n)
    const finance = await getOrderFinance(db, admin, created.id)
    expect(finance!.items.reduce((sum, item) => sum + item.refundedExternalMinor, 0n)).toBe(1060n)
    expect(finance!.items.reduce((sum, item) => sum + item.refundedCreditMinor, 0n)).toBe(600n)
    expect(finance!.items.reduce((sum, item) => sum + item.refundedVendorMinor, 0n)).toBe(1300n)
    expect((await db.select().from(order).where(eq(order.id, created.id)))[0]?.status).toBe('refunded')
    expect(await db.transaction(tx => recordOrderRefundOutcome(tx, rest.id, { kind: 'refunded', provider: 'fixture', providerRef: 'cash-remaining', amountMinor: rest.externalMinor, currency: 'USD' }))).toEqual(completed)
    await db.transaction(tx => recordOrderPayment(tx, created.id, evidence))
    expect((await db.select().from(order).where(eq(order.id, created.id)))[0]?.status).toBe('refunded')
    await expect(refundRequest(created.id, 'extra', 'goods-a', 1n)).rejects.toBeDefined()
  })

  it('releases capacity only on definite provider failure and rejects contradictory success later', async () => {
    const { created, credit } = await funded()
    const refund = await refundRequest(created.id, 'failed', 'goods-a', 1000n)
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    const failed = await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'definite_failure', provider: 'fixture', code: 'REJECTED' }))
    expect(failed.state).toBe('failed')
    expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(1400n)
    await expect(db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'refunded', provider: 'fixture', providerRef: 'contradiction', amountMinor: refund.externalMinor, currency: 'USD' })))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    expect((await refundRequest(created.id, 'replacement', 'goods-a', 1000n)).state).toBe('ready')
  })

  describe('a refund that the bank sent back', () => {
    const sentBack = (refund: OrderFinanceRefund, providerRef?: string) => db.transaction(tx => recordOrderRefundOutcome(tx, refund.id,
      { kind: 'definite_failure', provider: 'fixture', code: 'SENT_BACK', providerRef }))
    const statusOf = async (id: string) => (await db.select().from(order).where(eq(order.id, id)))[0]?.status

    it('does not count any more, once, and its items can be refunded again', async () => {
      const { created } = await funded(0n)
      const refund = await execute(await refundRequest(created.id, 'whole-line', 'goods-a', 1000n), 'sent-back')
      expect(await statusOf(created.id)).toBe('partially_refunded')
      const failed = await sentBack(refund, 'sent-back')
      expect(failed).toMatchObject({ state: 'failed', errorCode: 'SENT_BACK', providerRef: null, amountMinor: 1000n })
      expect(await sentBack(refund, 'sent-back')).toEqual(failed)
      expect(await statusOf(created.id)).toBe('paid')
      expect((await getOrderFinance(db, admin, created.id))!.items[0]).toMatchObject({ refundedMinor: 0n, refundedVendorMinor: 0n, refundedExternalMinor: 0n })
      // The message about its success can come late.
      expect(await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'refunded', provider: 'fixture', providerRef: 'sent-back', amountMinor: 1000n, currency: 'USD' }))).toEqual(failed)

      expect(await execute(await refundRequest(created.id, 'again', 'goods-a', 1000n), 'transfer-1')).toMatchObject({ state: 'executed', providerRef: 'transfer-1' })
      expect(await sentBack(refund, 'sent-back')).toEqual(failed)
      expect(await statusOf(created.id)).toBe('partially_refunded')
      const booked = (await db.select().from(ledgerEntries)).filter(entry => entry.idempotencyKey.startsWith('refund'))
      expect(booked.reduce((sum, entry) => sum + entry.delta, 0n)).toBe(-1000n)
      expect(booked).toHaveLength(3)
    })

    it('leaves a new refund of the same item open, with its share counted anew', async () => {
      const { created } = await funded(0n)
      const first = await execute(await refundRequest(created.id, 'first', 'goods-a', 1n), 'first')
      const second = await refundRequest(created.id, 'second', 'goods-a', 1n)
      expect([first.items[0]?.vendorMinor, second.items[0]?.vendorMinor]).toEqual([0n, 1n])
      await sentBack(first, 'first')
      expect(await getOrderRefund(db, admin, second.id)).toMatchObject({ state: 'ready', items: [{ amountMinor: 1n, vendorMinor: 0n, externalMinor: 1n }] })
      expect((await execute(second, 'second')).state).toBe('executed')
      expect((await getOrderFinance(db, admin, created.id))!.items[0]).toMatchObject({ refundedMinor: 1n, refundedVendorMinor: 0n })
      expect(await statusOf(created.id)).toBe('partially_refunded')
    })

    it('has to be the one that succeeded, in a purchase without credit', async () => {
      const { created } = await funded(0n)
      const refund = await execute(await refundRequest(created.id, 'named', 'goods-a', 1000n), 'named')
      for (const providerRef of [undefined, 'another']) await expect(sentBack(refund, providerRef)).rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
      expect(await getOrderRefund(db, admin, refund.id)).toEqual(refund)
    })

    it('stays as it is when the buyer paid a part with credit', async () => {
      const { created, credit } = await funded()
      const refund = await execute(await refundRequest(created.id, 'mixed', 'goods-a', 1000n), 'mixed')
      await expect(sentBack(refund, 'mixed')).rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
      expect(await getOrderRefund(db, admin, refund.id)).toEqual(refund)
      expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(1761n)
    })
  })

  it('rejects under/overpaid refund evidence and rolls all settlement effects back on persistence failure', async () => {
    const { created, credit } = await funded()
    const refund = await refundRequest(created.id, 'safe-settle', 'goods-a', 1000n)
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    const evidence = { kind: 'refunded' as const, provider: 'fixture', providerRef: 'settled-safe', amountMinor: refund.externalMinor, currency: 'USD' }
    await expect(db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { ...evidence, amountMinor: evidence.amountMinor + 1n })))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_CONFLICT' })
    await db.execute(sql`CREATE FUNCTION reject_finance_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private finance data'; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_finance_item BEFORE UPDATE ON order_finance_item FOR EACH ROW EXECUTE FUNCTION reject_finance_item()`)
    try {
      await expect(db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, evidence))).rejects.toMatchObject({ code: 'ORDER_FINANCE_INTEGRITY', message: 'ORDER_FINANCE_INTEGRITY' })
      expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(1400n)
      expect((await getOrderRefund(db, admin, refund.id))?.state).toBe('submitting')
      expect((await db.select().from(refundIntent))[0]?.status).toBe('pending')
      expect((await db.select().from(ledgerEntries)).some(entry => entry.idempotencyKey === `refund:${refund.id}`)).toBe(false)
    } finally {
      await db.execute(sql`DROP TRIGGER reject_finance_item ON order_finance_item`)
      await db.execute(sql`DROP FUNCTION reject_finance_item()`)
    }
    expect((await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, evidence))).state).toBe('executed')
    expect((await getAccountBalance(db, credit!)).maturedMinor).toBe(1761n)
  })

  it('counts as many units as the money pays back', async () => {
    const { created } = await funded()
    const lineId = created.lines.find(line => line.variantId === SKU_A)!.id
    await db.update(orderLine).set({ qty: 2 }).where(eq(orderLine.id, lineId))
    const refunded = async (operationId: string, amountMinor: bigint) => {
      await execute(await refundRequest(created.id, operationId, 'goods-a', amountMinor), operationId)
      return (await refundedUnits(db, created.id)).get(lineId)
    }
    expect(await refunded('compensation', 100n)).toEqual({ qty: 2, refunded: 0, underWay: 0 })
    expect(await refunded('first-unit', 400n)).toEqual({ qty: 2, refunded: 1, underWay: 0 })
    expect(await refunded('nearly-all', 499n)).toEqual({ qty: 2, refunded: 1, underWay: 0 })
    expect(await refunded('last-cent', 1n)).toEqual({ qty: 2, refunded: 2, underWay: 0 })
  })

  it('counts all units with the last of the price, also after a refund that named none', async () => {
    const { created } = await funded()
    const lineId = created.lines.find(line => line.variantId === SKU_A)!.id
    await db.update(orderLine).set({ qty: 2 }).where(eq(orderLine.id, lineId))
    await execute(await refundRequest(created.id, 'earlier', 'goods-a', 500n), 'earlier')
    await db.update(refundIntent).set({ lines: { [lineId]: { qty: 0, amount: '500' } } })
    await execute(await refundRequest(created.id, 'rest', 'goods-a', 500n), 'rest')
    expect((await refundedUnits(db, created.id)).get(lineId)).toEqual({ qty: 2, refunded: 2, underWay: 0 })
  })

  it('keeps managed orders out of legacy refund execution and pending-intent sweeps', async () => {
    const { created } = await funded()
    const provider = vi.fn(async () => ({ kind: 'pending' as const }))
    await expect(executeRefund(db, admin, created.id, [{ orderLineId: created.lines[0]!.id, qty: 1, amount: 1n }], provider))
      .rejects.toMatchObject({ code: 'ORDER_VALIDATION', field: 'finance' })
    const refund = await refundRequest(created.id, 'not-legacy', 'goods-a', 1000n)
    expect((await db.select().from(refundIntent).where(eq(refundIntent.id, refund.id)))[0])
      .toMatchObject({ financeManaged: true, lines: { [created.lines.find(line => line.variantId === SKU_A)!.id]: { amount: '1000' } } })
    expect(await reconcileStuckRefunds(db, provider)).toMatchObject({ scanned: 0 })
    expect(provider).not.toHaveBeenCalled()
  })

  it('preserves funding, hashes and original zero-managed defaults through migration replay', async () => {
    const { created } = await funded()
    const finance = await getOrderFinance(db, admin, created.id)
    const legacy = await db.transaction(tx => createOrder(tx, request('legacy')))
    const [before] = await db.select().from(order).where(eq(order.id, legacy.id))
    await pushSchema(db); await pushOrderFinanceSchema(db); await pushOrderFinanceSchema(db)
    expect(await getOrderFinance(db, admin, created.id)).toEqual(finance)
    const [after] = await db.select().from(order).where(eq(order.id, legacy.id))
    expect(after?.financeManaged).toBe(false)
    expect(after?.requestHash).toBe(before?.requestHash)
  })

  it('requires authentic transactions and known structural error identities', async () => {
    const { input } = await fixture()
    await expect(bindOrderFinance(db as unknown as PostgresTransaction<typeof orderFinanceSchema>, input)).rejects.toSatisfy(isTransactionCapabilityError)
    const error = new OrderFinanceError('ORDER_FINANCE_INVALID_INPUT', 'input')
    expect(isOrderFinanceError(error)).toBe(true)
    expect(isOrderFinanceError({ name: error.name, code: error.code, message: error.message, field: error.field, httpStatus: error.httpStatus })).toBe(true)
    expect(isOrderFinanceError({ name: error.name, code: 'OTHER', message: '', httpStatus: 422 })).toBe(false)
    expect(isOrderFinanceError(null)).toBe(false)
  })
})
