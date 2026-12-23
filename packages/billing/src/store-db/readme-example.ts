// The timer of the README. The tests run it, and readme-example.test.ts keeps the two the same.
import type Stripe from 'stripe'
import type { LedgerSeam } from '../index.js'
import type { StoreDatabase } from './index.js'
// README
import { reconcileOpenCharges } from './index.js'
// README end

export function stripeShop({ db, ledger, stripe }: { db: StoreDatabase; ledger: LedgerSeam; stripe: Stripe }) {
  // README
  const DAY = 24 * 60 * 60_000
  const UNPAID = ['requires_payment_method', 'requires_confirmation']
  // The bank asks the buyer. Vouchers and bank transfers have other actions, and the buyer has days for them.
  const AT_THE_BANK = ['use_stripe_sdk', 'redirect_to_url']

  // Run this every few minutes.
  const finishOpenCharges = () => reconcileOpenCharges({
    db, ledger,
    async resolveChargeOutcome({ chargeKey, openSince }) {
      const old = Date.now() - openSince.getTime() > DAY
      let { data: [payment] } = await stripe.paymentIntents.search({ query: `metadata['chargeKey']:'${chargeKey}'` })
      const unpaid = payment && (UNPAID.includes(payment.status) || AT_THE_BANK.includes(payment.next_action?.type ?? ''))
      // Nobody paid for a day. Cancel it first, so that nobody can pay it later.
      if (payment && old && unpaid) payment = await stripe.paymentIntents.cancel(payment.id)
      if (payment ? payment.status === 'canceled' : old) return 'failed'
      if (payment?.status !== 'succeeded') return null
      return { settled: true, providerRef: payment.id, amount: payment.amount_received, currency: payment.currency.toUpperCase() }
    },
  })
  // README end
  return { finishOpenCharges }
}
