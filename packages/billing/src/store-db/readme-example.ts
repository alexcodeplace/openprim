// The timer of the README. The tests run it, and readme-example.test.ts keeps the two the same.
import type Stripe from 'stripe'
import type { LedgerSeam } from '../index.js'
import type { StripeProvider } from '../stripe.js'
import type { StoreDatabase } from './index.js'
// README
import { reconcileOpenCharges } from './index.js'
// README end

export function stripeShop({ db, ledger, stripe, payments }: { db: StoreDatabase; ledger: LedgerSeam; stripe: Stripe; payments: StripeProvider }) {
  // README
  const DAY = 24 * 60 * 60_000

  // Run this every few minutes. `payments` is your Stripe provider, and `stripe` is Stripe's own client, which can search.
  const finishOpenCharges = () => reconcileOpenCharges({
    db, ledger,
    async resolveChargeOutcome({ chargeKey, openSince }) {
      const old = Date.now() - openSince.getTime() > DAY
      const { data: [found] } = await stripe.paymentIntents.search({ query: `metadata['chargeKey']:'${chargeKey}'` })
      if (!found) return old ? 'failed' : null
      const payment = { chargeKey, providerRef: found.id }
      let now = await payments.readCharge(payment)
      // Nobody paid for a day. Cancel it first, so that nobody can pay it later. A voucher or a bank transfer is `pending`, and has days.
      if (old && now.kind === 'requires_client_action') now = await payments.cancelCharge(payment)
      if (now.kind === 'cancelled') return 'failed'
      return now.kind === 'settled' || now.kind === 'refunded' ? { settled: true, ...now } : null
    },
  })
  // README end
  return { finishOpenCharges }
}
