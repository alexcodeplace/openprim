// The first example of "Subscriptions" in the README. The tests run it, and readme-example.test.ts keeps the two the same.
// README
import { dbLedger, ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { definePlans, plansSchema, pushSchema as pushPlans } from '@openprim/entitlements/plans'
import { pglite } from '@openprim/db/pglite'
import { ingestWebhook } from '../index.js'
import { stripe } from '../stripe.js'
import { billingSchema, dbWebhookEvents, pushSchema as pushBilling } from '../store-db/index.js'
import { dbSubscriptions, pushSchema, subscriptionSchema } from './index.js'
import { stripeSubscriptions } from './stripe.js'
// README end

export async function planShop(process: { env: { [name: string]: string | undefined } }) {
  // README
  const db = pglite({ ...ledgerSchema, ...billingSchema, ...plansSchema, ...subscriptionSchema })
  await pushLedger(db) // these create the tables, once
  await pushBilling(db)
  await pushPlans(db)
  await pushSchema(db)

  const secretKey = process.env.STRIPE_SECRET_KEY!
  const payments = stripe({ secretKey, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET! })
  const ledger = dbLedger(db)
  const plans = definePlans({ free: { limits: { seats: 1 } }, pro: { limits: { seats: 10 } } }, { default: 'free' })

  const subscriptions = dbSubscriptions(db, {
    provider: stripeSubscriptions(secretKey, { plans: { pro: process.env.STRIPE_PRICE_PRO! } }),
    ledger,
    // In the transaction that saves the subscription, once for each real change.
    onChange: (tx, { owner, plan, active, activeUntil }) => plans.setPlan(tx, owner, active ? plan : null, { until: activeUntil }),
  })

  // The button: send the buyer to this page of Stripe.
  const subscribe = (teamId: string) => subscriptions.start({
    owner: teamId, plan: 'pro', returnUrl: 'https://app.example/plan', cancelUrl: 'https://app.example/plan',
  })

  // The address that you give to Stripe.
  const webhook = (request: Request) => ingestWebhook(request, {
    provider: payments, dedupStore: dbWebhookEvents(db), ledger,
    dispatch: async (event) => { await subscriptions.handle(event) },
  })
  // README end
  return { db, plans, subscriptions, subscribe, webhook }
}
