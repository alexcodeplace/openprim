/**
 * The Pro plan is a subscription at PayPal. Each payment gives the team another month, and nothing else does: when the payments stop, the plan ends
 * by itself.
 */
import { confirmRefund, ingestWebhook, type PaymentProvider, type ProviderEvent } from '@openprim/billing'
import type { PaypalProvider } from '@openprim/billing/paypal'
import { dbWebhookEvents } from '@openprim/billing/store-db'
import { dbLedger } from '@openprim/ledger'
import { assertCan, system, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { and, desc, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm'
import { record, teamOf } from './audit.js'
import { subscriptions, type Db } from './db.js'
import type { AppJobs } from './jobs.js'
import { startPro } from './plans.js'

/** `paypal({ clientId, clientSecret, webhookId, merchantId })` from `@openprim/billing/paypal` is one. */
export type Payments = PaymentProvider & Pick<PaypalProvider, 'createSubscription' | 'getSubscription' | 'cancelSubscription'>

const DAY = 24 * 60 * 60_000

/** A month, and three days for a card that is refused at first. */
function monthAfter(paidAt: Date): Date {
  const until = new Date(paidAt.getTime() + 3 * DAY)
  until.setUTCMonth(until.getUTCMonth() + 1)
  return until
}

export function createBilling(db: Db, { payments, jobs, origin, proPlanId }: { payments: Payments; jobs: AppJobs; origin: string; proPlanId: string }) {
  const ledger = dbLedger(db)
  const dedupStore = dbWebhookEvents(db)

  /** The subscription that takes money now. PayPal knows best, because people can cancel there, too. */
  async function running(teamId: string): Promise<string | null> {
    const [latest] = await db.select({ id: subscriptions.id }).from(subscriptions)
      // One that nobody has paid is over after a day.
      .where(and(eq(subscriptions.teamId, teamId), or(isNotNull(subscriptions.paidUntil), gt(subscriptions.createdAt, new Date(Date.now() - DAY)))))
      .orderBy(desc(subscriptions.createdAt)).limit(1)
    return latest && (await payments.getSubscription(latest.id)).state === 'ACTIVE' ? latest.id : null
  }

  async function paid({ subscriptionId, paidAt }: Extract<ProviderEvent, { kind: 'settlement' }>): Promise<void> {
    if (!subscriptionId) return
    const { customId: teamId, planId } = await payments.getSubscription(subscriptionId)
    // Another product of the same PayPal account.
    if (!teamId || planId !== proPlanId) return
    const until = monthAfter(paidAt ? new Date(paidAt) : new Date())
    await db.transaction(async (tx) => {
      // Only when it is news: the same payment can be reported again, and an older one can come late.
      const news = await tx.insert(subscriptions).values({ id: subscriptionId, teamId, paidUntil: until }).onConflictDoUpdate({
        target: subscriptions.id,
        set: { paidUntil: until },
        setWhere: or(isNull(subscriptions.paidUntil), lt(subscriptions.paidUntil, until)),
      }).returning({ id: subscriptions.id })
      if (news.length === 0) return
      await startPro(tx, teamId, until)
      await record(tx, { ...system, tenantId: teamId }, 'plan.paid', ['subscription', subscriptionId])
      await jobs.add(tx, 'paid', { teamId, until: until.toISOString() })
    })
  }

  return {
    /** Send them to `approvalUrl`, where they agree. The plan starts with the first payment. */
    async subscribe(actor: Actor) {
      assertCan(actor, 'billing.manage')
      const teamId = teamOf(actor)
      if (await running(teamId)) throw refusal('ALREADY_SUBSCRIBED', 409)
      const { id, approvalUrl } = await payments.createSubscription({
        planId: proPlanId, customId: teamId, idempotencyKey: crypto.randomUUID(), returnUrl: `${origin}/plan`, cancelUrl: `${origin}/plan`,
      })
      await db.insert(subscriptions).values({ id, teamId })
      return { approvalUrl }
    },

    /** They keep the plan for what they have paid. */
    async cancel(actor: Actor): Promise<void> {
      assertCan(actor, 'billing.manage')
      const subscriptionId = await running(teamOf(actor))
      if (!subscriptionId) throw refusal('NOT_SUBSCRIBED', 409)
      await payments.cancelSubscription({ subscriptionId, reason: 'Cancelled by the customer', idempotencyKey: `cancel-${subscriptionId}` })
      await record(db, actor, 'plan.cancelled', ['subscription', subscriptionId])
    },

    /** The address that you enter at PayPal. Each payment gets into the ledger, too. */
    webhook: (request: Request): Promise<Response> => ingestWebhook(request, {
      provider: payments, dedupStore, ledger,
      async dispatch(event) {
        if (event.kind === 'settlement') await paid(event)
        if (event.kind === 'refund') await confirmRefund(event.refundKey, event, { ledger })
      },
    }),
  }
}
