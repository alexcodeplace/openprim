/**
 * The Pro plan is a subscription at Stripe. `dbSubscriptions` keeps it, and says in one transaction with it which plan the team has now: after a
 * payment, when a card is refused for days, after a refund, and at the end. It needs `npm install stripe`, too.
 */
import { auditStatement } from '@openprim/audit'
import { ingestWebhook, type PaymentProvider } from '@openprim/billing'
import { dbWebhookEvents } from '@openprim/billing/store-db'
import { stripe } from '@openprim/billing/stripe'
import { dbSubscriptions, type SubscriptionProvider } from '@openprim/billing/subscriptions'
import { stripeSubscriptions } from '@openprim/billing/subscriptions/stripe'
import { dbLedger } from '@openprim/ledger'
import { assertCan, system, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { entry, record, teamOf } from './audit.js'
import type { Db } from './db.js'
import type { AppJobs } from './jobs.js'
import { plans } from './plans.js'

export type Payments = { events: PaymentProvider; subscriptions: SubscriptionProvider }

/**
 * `proPrice` is the ID of the monthly price that you made at Stripe. For PayPal, this function is all that changes, with `paypal` from
 * `@openprim/billing/paypal`: `{ events: paypal, subscriptions: paypalSubscriptions(paypal, { plans: { pro: 'P-…' } }) }`.
 */
export const withStripe = ({ secretKey, webhookSecret, proPrice }: { secretKey: string; webhookSecret: string; proPrice: string }): Payments => ({
  events: stripe({ secretKey, webhookSecret }),
  subscriptions: stripeSubscriptions(secretKey, { plans: { pro: proPrice } }),
})

export function createBilling(db: Db, { payments, jobs, origin }: { payments: Payments; jobs: AppJobs; origin: string }) {
  const ledger = dbLedger(db)
  const dedupStore = dbWebhookEvents(db)
  const subscriptions = dbSubscriptions(db, {
    provider: payments.subscriptions,
    ledger,
    async onChange(tx, { owner, plan, active, activeUntil, status }, before) {
      await plans.setPlan(tx, owner, active ? plan : null, { until: activeUntil })
      await record(tx, { ...system, tenantId: owner }, 'plan.changed', ['team', owner], { plan, active, status })
      // Stripe sends the receipts, if you turn that on. This is for the first payment, and not for every month.
      if (active && !before.active) await jobs.add(tx, 'planStarted', { teamId: owner })
    },
  })

  /** The team of somebody who may pay for it. */
  function payingTeam(actor: Actor): string {
    assertCan(actor, 'billing.manage')
    return teamOf(actor)
  }

  return {
    /** Send them to `url`, where they pay. */
    subscribe: async (actor: Actor) => subscriptions.start({ owner: payingTeam(actor), plan: 'pro', returnUrl: `${origin}/plan`, cancelUrl: `${origin}/plan` }),

    /** For the page they come back to, so that they don't wait for the message of Stripe. */
    async refresh(actor: Actor): Promise<void> {
      await subscriptions.refresh(payingTeam(actor))
    },

    /** They keep the plan for what they have paid. */
    async cancel(actor: Actor): Promise<void> {
      const owner = payingTeam(actor)
      // `plan.changed` says that it ends, and this says who wanted it.
      const { subscription } = await subscriptions.cancel({ owner, alsoSave: (_subscription, tx) => [auditStatement(tx, entry(actor, 'plan.cancelled', ['team', owner]))] })
      if (!subscription) throw refusal('NO_SUBSCRIPTION', 404)
    },

    /** Finds what a lost message would have said, and ends what was not paid. */
    check: () => subscriptions.check(),

    /** The address that you enter at Stripe. Each payment and refund gets into the ledger, too. */
    webhook: (request: Request): Promise<Response> => ingestWebhook(request, {
      provider: payments.events, dedupStore, ledger,
      dispatch: async (event) => { await subscriptions.handle(event) },
    }),
  }
}
