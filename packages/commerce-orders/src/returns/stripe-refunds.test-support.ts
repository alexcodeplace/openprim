import { confirmRefund, confirmSettlement, ingestWebhook, refundCharge, type LedgerSeam, type ProviderEvent, type RefundResult } from '@openprim/billing'
import { stripe } from '@openprim/billing/stripe'
import type { TransactionalDatabase } from '@openprim/db'
import { appendEntry, ledgerEntries, ledgerSchema } from '@openprim/ledger'
import { asc, sql } from 'drizzle-orm'
import { system } from '@openprim/util/actor'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import { markPaid } from '../mark-paid.js'
import { ordersSchema } from '../schema.js'
import { executeRefund } from './execute-refund.js'
import { reconcileStuckRefunds } from './reconcile-stuck-refunds.js'
import type { RefundPort } from './types.js'

export const schema = { ...ordersSchema, ...ledgerSchema }
export type Db = TransactionalDatabase<typeof schema>
export const ledger: LedgerSeam = { appendEntry: appendEntry as LedgerSeam['appendEntry'] }
const admin = system

export async function createLedgerTable(db: Pick<Db, 'execute'>) {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delta bigint NOT NULL,
    currency text, reason text NOT NULL, ref jsonb, idempotency_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`)
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_idempotency_key_uq ON ledger_entries (idempotency_key)`)
}

type StripeRefund = { id: string; object: 'refund'; status: string; payment_intent: string; amount: number; currency: string; metadata: Record<string, string> }
let ids = 0
const stripeId = (prefix: string) => `${prefix}_3Nispe2eZvKYlo2C${String(++ids).padStart(8, '0')}`

/** One payment at Stripe. As there, a known idempotency key gets the first answer again, and is refused with another request. */
function stripeWith(chargeKey: string | undefined) {
  const payment = { id: stripeId('pi'), currency: 'eur', metadata: chargeKey === undefined ? {} : { chargeKey } }
  const refunds: StripeRefund[] = []
  const known = new Map<string, { request: string; refund: StripeRefund }>()
  const network = { losesAnswers: false }
  const client = {
    paymentIntents: { retrieve: async () => structuredClone(payment) },
    refunds: {
      async create(params: { payment_intent: string; amount: number; metadata: Record<string, string> }, { idempotencyKey: key }: { idempotencyKey: string }) {
        const request = JSON.stringify(params)
        const first = known.get(key)
        if (first && first.request !== request) throw new Error('Keys for idempotent requests can only be used with the same parameters')
        const refund = first?.refund ?? { ...params, id: stripeId('re'), object: 'refund' as const, status: 'succeeded', currency: 'eur' }
        if (!first) {
          known.set(key, { request, refund })
          refunds.push(refund)
        }
        if (network.losesAnswers) throw new Error('The connection was lost')
        return structuredClone(refund)
      },
      list: async () => ({ data: structuredClone(refunds), has_more: false }),
    },
    webhooks: { constructEventAsync: async (raw: string) => JSON.parse(raw) as unknown },
  }
  return { client, payment, refunds, network }
}

/** An order of 100.00 that is paid and booked. `chargeKey: null` is a payment that was not made with our adapter. */
export async function paidOrder(db: Db, options: { chargeKey?: null } = {}) {
  const order = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { userId: '33333333-3333-4333-8333-333333333333' }, currency: 'EUR', priceMode: 'inclusive',
    subtotal: 10000n, tax: 0n, discount: 0n, total: 10000n,
    lines: [{ variantId: '11111111-1111-4111-8111-111111111111', kind: 'physical', qty: 1, unitPrice: 10000n, lineTotal: 10000n, currency: 'EUR', vendorId: null }],
    splits: [{ vendorId: null, amount: 10000n, funder: 'platform' }],
  }))
  const chargeKey = `charge:${order.id}`
  const { client, payment, refunds, network } = stripeWith(options.chargeKey === null ? undefined : chargeKey)
  const provider = stripe({ secretKey: 'sk_test', webhookSecret: 'whsec_test', stripe: client, refundRouting: 'platform', resolvePaymentIntentId: (id: string) => id })
  await db.transaction((tx) => claimForCharge(tx, order.id))
  await db.transaction((tx) => markPaid(tx, order.id, payment.id))
  await confirmSettlement(chargeKey, { amount: 10000n, currency: 'EUR' }, { ledger, db })

  const refund = (port: RefundPort) =>
    executeRefund(db, admin, order.id, [{ orderLineId: order.lines[0]!.id, qty: 1, amount: 6000n }], port, { operationId: 'form-1', lookup: provider })
  const refundId = () => refunds[0]!.id
  const oldKeys = {
    shop: () => `refund:${payment.id}:${refundId()}`,
    webhook: () => `refund:${encodeURIComponent(chargeKey)}:${refundId()}`,
  }
  let events = 0
  const book = (key: string, input: Parameters<typeof confirmRefund>[1]) => confirmRefund(key, input, { ledger, db })
  const some = ({ chargeKey, amount, currency, providerRef }: Extract<RefundResult | ProviderEvent, { kind: 'refund' | 'refunded' }>) => ({ chargeKey, amount, currency, providerRef })

  /** Everything that may book the refund, or book it again. */
  const callers = {
    async webhook(fields: 'all' | 'some' = 'all') {
      const payload = { id: `evt_${++events}`, type: 'refund.updated', data: { object: refunds[0] } }
      const answer = await ingestWebhook(new Request('https://shop.example/stripe', { method: 'POST', headers: { 'stripe-signature': 'x' }, body: JSON.stringify(payload) }), {
        provider, ledger, db, dedupStore: { claim: async () => 'won', markProcessed: async () => {} },
        async dispatch(event) {
          if (event.kind === 'refund') await book(event.refundKey, fields === 'all' ? event : some(event))
        },
      })
      if (answer.status !== 200) throw new Error(await answer.text())
    },
    /** `executeRefund` with the same `operationId`, and then the app books the result. */
    async shop(fields: 'all' | 'some' = 'all') {
      const result = await refund(provider.refund)
      if (result.kind !== 'refunded') throw new Error(result.kind)
      await book(result.refundKey, fields === 'all' ? result : some(result))
    },
    shopThroughRefundCharge: async () => void await refund((request) => refundCharge(request, { provider, ledger, db })),
    timer: async () => void await reconcileStuckRefunds(db, async (request) =>
      request.chargeKey === payment.id ? refundCharge(request, { provider, ledger, db }) : { kind: 'pending' }, { lookup: provider }),
  }

  /** What an earlier version did with the refund: Stripe got the same request, and the shop used the payment's ID in the key. */
  const oldPort: RefundPort = async (request) => {
    const made = await client.refunds.create(
      { payment_intent: request.chargeKey, amount: request.amount, metadata: { platformRefundKey: request.refundKey } }, { idempotencyKey: request.refundKey })
    return { kind: 'refunded', refundKey: `refund:${request.chargeKey}:${made.id}`, chargeKey: request.chargeKey, providerRef: made.id, amount: made.amount, currency: 'EUR' }
  }
  const earlierVersion = {
    refunds: () => refund(oldPort),
    /** Stripe made the refund, and the app never heard of it. */
    async losesTheAnswer() {
      network.losesAnswers = true
      await refund(oldPort).then(() => { throw new Error('nothing was lost') }, () => {})
      network.losesAnswers = false
    },
    async books(by: 'shop' | 'webhook') {
      const key = oldKeys[by]()
      await ledger.appendEntry(db, { key, delta: -6000n, currency: 'EUR', reason: `refund:${by === 'shop' ? payment.id : chargeKey}:${key}` })
    },
  }
  const entries = async () => (await db.select({ key: ledgerEntries.idempotencyKey, delta: ledgerEntries.delta }).from(ledgerEntries).orderBy(asc(ledgerEntries.createdAt)))
    .filter(({ key }) => key.includes(order.id) || key.includes(encodeURIComponent(chargeKey)) || key.includes(payment.id) || (refunds[0] && key.includes(refunds[0].id)))
  return {
    order, provider, callers, earlierVersion, oldKeys, refunds, refundId, chargeKey, payment, refund,
    refundEntries: async () => (await entries()).filter(({ key }) => key.startsWith('refund:')).map(({ key }) => key),
    balance: async () => (await entries()).reduce((sum, { delta }) => sum + delta, 0n),
  }
}
