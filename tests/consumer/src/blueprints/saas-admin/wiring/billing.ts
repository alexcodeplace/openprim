/**
 * The Pro plan is a subscription at PayPal. Each payment gives the team another month, and nothing else does: when the payments stop, the plan ends
 * by itself. When you refund the last payment at PayPal, it ends at once.
 */
import { confirmRefund, ingestWebhook, type PaymentProvider, type ProviderEvent } from '@openprim/billing'
import type { PaypalProvider } from '@openprim/billing/paypal'
import { dbWebhookEvents } from '@openprim/billing/store-db'
import { lock } from '@openprim/db/locking'
import { dbLedger } from '@openprim/ledger'
import { assertCan, system, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { and, desc, eq, gt, isNotNull, isNull, lt, lte, or } from 'drizzle-orm'
import { record, teamOf } from './audit.js'
import { subscriptions, type Db, type Tx } from './db.js'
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

  /** The subscriptions of a team as PayPal knows them, because people can cancel there, too. Somebody can have started two, and agreed to one. */
  async function subscriptionsOf(teamId: string) {
    const rows = await db.select({ id: subscriptions.id }).from(subscriptions)
      // One that nobody has paid is over after a day.
      .where(and(eq(subscriptions.teamId, teamId), or(isNotNull(subscriptions.paidUntil), gt(subscriptions.createdAt, new Date(Date.now() - DAY)))))
      .orderBy(desc(subscriptions.createdAt)).limit(10)
    return Promise.all(rows.map(({ id }) => payments.getSubscription(id)))
  }

  /** The team can have had several subscriptions. The plan lasts as long as the one that is paid for longest. */
  async function updatePlan(tx: Tx, teamId: string): Promise<Date> {
    // Two payments at the same moment take turns, so that the second one sees the first.
    await lock(tx, `plan:${teamId}`)
    const [longest] = await tx.select({ paidUntil: subscriptions.paidUntil }).from(subscriptions)
      .where(and(eq(subscriptions.teamId, teamId), isNotNull(subscriptions.paidUntil))).orderBy(desc(subscriptions.paidUntil)).limit(1)
    const ends = longest!.paidUntil!
    await startPro(tx, teamId, ends)
    return ends
  }

  async function paid({ subscriptionId, chargeKey, amount, paidAt }: Extract<ProviderEvent, { kind: 'settlement' }>): Promise<void> {
    if (!subscriptionId) return
    const until = monthAfter(paidAt ? new Date(paidAt) : new Date())
    await db.transaction(async (tx) => {
      // Finds nothing for another product of the same PayPal account, because every team that pays has a row since `subscribe`. And nothing when it
      // is no news: the same payment can be reported again, and an older one can come late.
      const [news] = await tx.update(subscriptions).set({ paidUntil: until, paymentId: chargeKey, amount })
        .where(and(eq(subscriptions.id, subscriptionId), or(isNull(subscriptions.paidUntil), lt(subscriptions.paidUntil, until))))
        .returning({ teamId: subscriptions.teamId })
      if (!news) return
      const ends = await updatePlan(tx, news.teamId)
      await record(tx, { ...system, tenantId: news.teamId }, 'plan.paid', ['subscription', subscriptionId])
      await jobs.add(tx, 'paid', { teamId: news.teamId, until: ends.toISOString() })
    })
  }

  /** Whoever gets the whole last payment back has no plan for it. A part of it, or an earlier payment, changes nothing. */
  async function refunded({ subscriptionId, providerChargeId, amount }: Extract<ProviderEvent, { kind: 'refund' }>): Promise<void> {
    if (!subscriptionId) return
    const now = new Date()
    await db.transaction(async (tx) => {
      const [ended] = await tx.update(subscriptions).set({ paidUntil: now }).where(and(
        eq(subscriptions.id, subscriptionId), eq(subscriptions.paymentId, providerChargeId), lte(subscriptions.amount, amount), gt(subscriptions.paidUntil, now),
      )).returning({ teamId: subscriptions.teamId })
      if (!ended) return
      await updatePlan(tx, ended.teamId)
      await record(tx, { ...system, tenantId: ended.teamId }, 'plan.refunded', ['subscription', subscriptionId])
    })
  }

  return {
    /** Send them to `approvalUrl`, where they agree. The plan starts with the first payment. */
    async subscribe(actor: Actor) {
      assertCan(actor, 'billing.manage')
      const teamId = teamOf(actor)
      const known = await subscriptionsOf(teamId)
      if (known.some(({ state }) => state === 'APPROVED' || state === 'ACTIVE')) throw refusal('ALREADY_SUBSCRIBED', 409)
      // They went away before they agreed, so they go on with the same one.
      const waiting = known.find((each) => each.approvalUrl && each.planId === proPlanId)
      if (waiting) return { approvalUrl: waiting.approvalUrl }
      const { id, approvalUrl } = await payments.createSubscription({
        planId: proPlanId, customId: teamId, idempotencyKey: crypto.randomUUID(), returnUrl: `${origin}/plan`, cancelUrl: `${origin}/plan`,
      })
      await db.insert(subscriptions).values({ id, teamId })
      return { approvalUrl }
    },

    /** They keep the plan for what they have paid. */
    async cancel(actor: Actor): Promise<void> {
      assertCan(actor, 'billing.manage')
      // PayPal suspends one when a card is refused again and again, and it can go on later.
      const running = (await subscriptionsOf(teamOf(actor))).filter(({ state }) => state === 'ACTIVE' || state === 'SUSPENDED')
      if (running.length === 0) throw refusal('NOT_SUBSCRIBED', 409)
      for (const { id } of running) {
        await payments.cancelSubscription({ subscriptionId: id, reason: 'Cancelled by the customer', idempotencyKey: `cancel-${id}` })
        await record(db, actor, 'plan.cancelled', ['subscription', id])
      }
    },

    /** The address that you enter at PayPal. Each payment gets into the ledger, too. */
    webhook: (request: Request): Promise<Response> => ingestWebhook(request, {
      provider: payments, dedupStore, ledger,
      async dispatch(event) {
        if (event.kind === 'settlement') await paid(event)
        if (event.kind === 'refund') {
          await confirmRefund(event.refundKey, event, { ledger })
          await refunded(event)
        }
      },
    }),
  }
}
