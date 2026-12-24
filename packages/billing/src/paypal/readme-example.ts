// The PayPal example of the README. The tests run it, and readme-example.test.ts keeps the two the same.
import type { TransactionalDatabase } from '@openprim/db'
import type { LedgerSchema } from '@openprim/ledger'
import type { DedupStore } from '../index.js'
import type { PaypalProvider } from './index.js'
// README
import { and, eq, getTableColumns, inArray, isNotNull, sql, type SQL } from 'drizzle-orm'
import { bigint, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { confirmRefund, confirmSettlement, ingestWebhook, isChargeFailedError } from '../index.js'
import { paypalOrderId, type PaypalWebhookEvent } from './index.js'
import { dbLedger } from '@openprim/ledger'
// README end

/** Every shop has a table like this. */
export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  total: bigint('total', { mode: 'bigint' }).notNull(),
  currency: text('currency').notNull(),
  status: text('status').notNull().default('waiting'),
})

// README
// One row for each time a buyer starts to pay. `review` means that a person has to look at it: the money came for an order
// that had changed, or was paid or cancelled already.
export const payments = pgTable('payments', {
  key: text('key').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id),
  amount: bigint('amount', { mode: 'bigint' }).notNull(), // 1250n is 12.50
  currency: text('currency').notNull(),
  paypalId: text('paypal_id').unique(),
  status: text('status').notNull().default('waiting'), // later paid, failed, refunded or review
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('one_waiting_payment').on(table.orderId).where(sql`status = 'waiting'`)])
// README end

export type ShopSetup = {
  db: TransactionalDatabase<LedgerSchema>
  paypal: PaypalProvider
  dedupStore: DedupStore
}

export function paypalShop({ db, paypal, dedupStore }: ShopSetup) {
  // README
  // The order wants money: it's waiting, and no earlier payment of it needs a look.
  const wantsMoney = sql<boolean>`${orders.status} = 'waiting' AND NOT EXISTS (
    SELECT 1 FROM payments AS other WHERE other.order_id = ${orders.id} AND other.status = 'review')`
  // Payments that can still get money. `wanted` says whether the order wants exactly this one.
  const findPayments = (where?: SQL) => db
    .select({
      ...getTableColumns(payments),
      wanted: sql<boolean>`${wantsMoney} AND ${payments.status} = 'waiting' AND ${payments.amount} = ${orders.total} AND ${payments.currency} = ${orders.currency}`,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(isNotNull(payments.paypalId), inArray(payments.status, ['waiting', 'failed']), where))
  type Payment = Awaited<ReturnType<typeof findPayments>>[number]

  // 1. The buyer clicks your button. Send them to `clientSecret`, the approval page at PayPal.
  async function startPayment(orderId: string) {
    const earlier = await finishOrder(orderId)
    if (earlier && earlier.kind !== 'failed' && earlier.kind !== 'refunded') return earlier

    const [order] = await db.select().from(orders).where(and(eq(orders.id, orderId), wantsMoney))
    if (!order) throw new Error('This order is not waiting for a payment')
    // Save the payment before PayPal hears of it. After a double click or a lost answer, this finds the same row again.
    await db.insert(payments).values({ key: crypto.randomUUID(), orderId, amount: order.total, currency: order.currency }).onConflictDoNothing()
    const [payment] = await db.select().from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, 'waiting')))
    if (!payment) throw new Error('This payment has just ended. Try again')
    const result = await paypal.charge({
      chargeKey: payment.key,
      amount: payment.amount,
      currency: payment.currency,
      paypal: {
        returnUrl: `https://shop.example/paypal/return?order=${orderId}`,
        cancelUrl: 'https://shop.example/cart',
      },
    })
    if (result.kind !== 'requires_client_action') throw new Error('PayPal returned no approval page')
    await db.update(payments).set({ paypalId: result.providerRef }).where(eq(payments.key, payment.key))
    return result
  }

  // 2. PayPal sends the buyer back to `returnUrl`. Call this, and send them to `clientSecret` if they have to approve first.
  //    Otherwise, also on null, show the order's status: money can come for an order that had changed.
  async function finishOrder(orderId: string) {
    const [payment] = await findPayments(and(eq(payments.orderId, orderId), eq(payments.status, 'waiting')))
    return payment ? finishPayment(payment) : null
  }

  // 3. The webhook does the same when the buyer closes the tab, or when PayPal completes the payment later. Money can come
  //    for a payment that had failed, so it looks at those too.
  const paypalWebhook = (request: Request) => ingestWebhook(request, {
    provider: paypal, dedupStore, ledger: dbLedger(db),
    dispatch: async (event) => {
      const paypalId = paypalOrderId(event)
      const [payment] = paypalId ? await findPayments(eq(payments.paypalId, paypalId)) : []
      if (!payment) return
      const { kind } = await finishPayment(payment)
      // PayPal took the money, but its order doesn't show it yet. After an error PayPal sends the event again.
      const took = event.kind === 'other' && (event.raw as PaypalWebhookEvent).event_type === 'PAYMENT.CAPTURE.COMPLETED'
      if (took && kind !== 'settled' && kind !== 'refunded') throw new Error(`Payment ${payment.key} is ${kind}, but PayPal took the money`)
    },
  })

  // 4. Run this every few minutes. It finishes what a crash or a lost answer left open, one payment at a time.
  async function finishOpenPayments() {
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000)
    for (const payment of await findPayments(eq(payments.status, 'waiting'))) {
      const result = await finishPayment(payment).catch((error: unknown) => console.error(`Payment ${payment.key} is still open`, error))
      const open = !result || result.kind === 'pending' || result.kind === 'requires_client_action'
      if (!open || payment.createdAt > monthAgo) continue
      console.error(`Look at payment ${payment.key}: PayPal hasn't finished it in a month`)
      await db.update(payments).set({ status: 'failed' }).where(and(eq(payments.key, payment.key), eq(payments.status, 'waiting')))
    }
  }

  async function finishPayment({ key, orderId, paypalId, amount, currency, wanted }: Payment) {
    const request = { chargeKey: key, providerRef: paypalId!, amount, currency }
    // When the order doesn't want the money, take none. Only look whether it came already.
    const result = await (wanted ? paypal.captureOrder(request) : paypal.readCapture(request)).catch((error: unknown) => {
      if (isChargeFailedError(error)) return null
      throw error
    }) ?? { kind: 'failed' as const }
    if (result.kind === 'pending' || result.kind === 'requires_client_action') return result

    // All of this is saved or none of it. After a crash the payment still waits, and the timer comes back to it.
    await db.transaction(async (tx) => {
      if (result.kind !== 'settled') {
        await tx.update(payments).set({ status: result.kind }).where(and(eq(payments.key, key), eq(payments.status, 'waiting')))
        return
      }
      const [news] = await tx.update(payments).set({ status: 'paid' })
        .where(and(eq(payments.key, key), inArray(payments.status, ['waiting', 'failed']))).returning()
      if (!news) return
      await confirmSettlement(key, result, { ledger: dbLedger(tx) })
      if (result.refundedAmount) {
        await confirmRefund(`refund:${key}`, { chargeKey: key, amount: result.refundedAmount, currency }, { ledger: dbLedger(tx) })
      }
      const [paid] = await tx.update(orders).set({ status: 'paid' })
        .where(and(eq(orders.id, orderId), eq(orders.status, 'waiting'), eq(orders.total, amount), eq(orders.currency, currency))).returning()
      if (paid) return
      await tx.update(payments).set({ status: 'review' }).where(eq(payments.key, key))
      console.error(`Look at payment ${key}: its order was cancelled, changed or paid already`)
    })
    return result
  }
  // README end

  return { startPayment, finishOrder, paypalWebhook, finishOpenPayments }
}
