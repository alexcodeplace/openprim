import type { PostgresTransaction, Schema, TransactionalDatabase } from '@openprim/db'
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQLWrapper } from 'drizzle-orm'
import { InvalidRequestError, UnsupportedOperation } from '../errors.js'
import { confirmRefund, confirmRefundFailed, confirmSettlement, idempotencyKey, type LedgerDeps, type ProviderEvent } from '../index.js'
import { now } from '../store-db/clock.js'
import { SubscriptionError } from './errors.js'
import type { SubscriptionNews, SubscriptionPayment, SubscriptionProvider, SubscriptionReading, SubscriptionStatus } from './provider.js'
import { billingSubscriptionOwners as owners, billingSubscriptions as subscriptions } from './schema.js'

/** Your database, not a transaction: the store saves what it is about to do before it asks the provider. */
export type SubscriptionDatabase<S extends Schema> = TransactionalDatabase<S> & { readonly $platformTransaction?: never }

/** What an owner has now, over all their subscriptions. */
export type Subscription = {
  owner: string
  /** Your own name of the plan, also when it isn't active any more. */
  plan: string
  /** The owner may use the plan now. The days of grace count. */
  active: boolean
  /** The end of what was paid, or of the trial. Null as long as nothing was paid. */
  paidUntil: Date | null
  /** `paidUntil` and the days of grace, as long as another payment can come. This is the `until` of `setPlan` in `@openprim/entitlements`. */
  activeUntil: Date | null
  seats: number
  status: SubscriptionStatus
  /** It was canceled, and ends then. */
  endsAt: Date | null
  /** The plan and the seats from the next payment on. PayPal takes the price of a change only then. */
  nextPlan: string | null
  nextSeats: number | null
  /** `stripe` or `paypal`. */
  provider: string
  providerRef: string | null
  /** The last payment. It is the `chargeKey` and the `providerChargeId` of its refund. */
  paymentRef: string | null
}

/** What `onChange` said the last time. `plan` is null when the owner never had one. */
export type SubscriptionBefore = { plan: string | null; active: boolean }

/** Something that a person has to look at. */
export type SubscriptionProblem = {
  /**
   * - `second_subscription`: the owner agreed to two. The second one is ended at the provider. If it was paid, send the money back.
   * - `payment_after_end`: a payment came for a subscription that is over. It is booked, and gives no plan. Send it back.
   * - `unknown_price`: the subscription has a price that isn't in `plans`. The owner keeps the plan they have.
   * - `refund_failed`: the buyer didn't get a refund, and you have the money back.
   * - `refund_not_booked`: the provider says that a payment went back, and its message about it never came. Book it by hand.
   */
  kind: 'second_subscription' | 'payment_after_end' | 'unknown_price' | 'refund_failed' | 'refund_not_booked'
  /** For your staff. */
  message: string
  owner: string
  provider: string
  providerRef: string
  paymentRef?: string
  amount?: bigint
  currency?: string
}

export type SubscriptionOptions<S extends Schema> = {
  /** `stripeSubscriptions(…)` or `paypalSubscriptions(…)`. An app with both has a store for each, with the same tables. */
  provider: SubscriptionProvider
  /** `dbLedger(db)` from `@openprim/ledger`. Each payment and refund is booked once. */
  ledger: LedgerDeps['ledger']
  /**
   * Runs in the transaction that saves the change, once for each real change. It gets what the owner has now, over all their
   * subscriptions, and what they had before. When it throws, nothing of the change is saved, and the event comes again.
   */
  onChange: (tx: PostgresTransaction<S>, subscription: Subscription, before: SubscriptionBefore) => void | Promise<void>
  /** How long a late payment changes nothing. At least 1, because the provider needs some hours for each payment. The default is 3. */
  graceDays?: number
  /** It can run more than once for the same thing. The default is `console.error`. */
  onProblem?: (problem: SubscriptionProblem) => void | Promise<void>
}

type Pages = { returnUrl: string; cancelUrl: string }
type OnCheckError = (error: unknown, subscription: { owner: string; providerRef: string | null }) => void | Promise<void>

export type CancelRequest<S extends Schema> = {
  owner: string
  /** At once, and not when the paid time is over. */
  now?: boolean
  /**
   * Statements that are saved together with the cancellation, or neither, such as an entry in your log:
   * `(subscription, db) => [auditStatement(db, …)]`. It gets what was there until now, and runs only when something is canceled.
   */
  alsoSave?: (subscription: Subscription, db: PostgresTransaction<S>) => readonly SQLWrapper[] | Promise<readonly SQLWrapper[]>
}

export interface Subscriptions<S extends Schema = Schema> {
  /**
   * Gives the page where the buyer agrees. Two clicks give the same page. It throws `ALREADY_SUBSCRIBED` when the owner has a
   * subscription, or has agreed to one that isn't paid yet. Only the first subscription of an owner has a trial.
   *
   * After `cancel`, one at Stripe goes on until the paid time is over, and this throws until then, also for another plan: call `resume`, and
   * then `change`. One at PayPal has ended at once. Whoever comes back to the same plan then pays when the paid time is over.
   */
  start(request: { owner: string; plan: string; seats?: number; price?: string; trialDays?: number; email?: string } & Pages): Promise<{ url: string }>
  /** What the owner has now, or null when they never had a subscription. */
  get(owner: string): Promise<Subscription | null>
  /** The same, after asking the provider. Call it on the return page, so that the buyer doesn't wait for the webhook. */
  refresh(owner: string): Promise<Subscription | null>
  /**
   * Another plan, another number of seats, or another price of the plan. With `confirm`, send the buyer to `url`: until they are done
   * there, everything stays as it is.
   */
  change(request: { owner: string; plan?: string; seats?: number; price?: string } & Pages): Promise<{ kind: 'changed'; subscription: Subscription } | { kind: 'confirm'; url: string }>
  /**
   * Takes no more payments. The owner keeps the plan until the end of what they paid. With `now`, it ends at once. Money goes back only
   * when you send it. `canceled` is false when there was nothing to cancel, or it was canceled before. Of two clicks at once, one gets true.
   *
   * When the provider can't be reached, it throws, and `check` cancels it later: the cancellation is saved by then.
   */
  cancel(request: CancelRequest<S>): Promise<{ canceled: boolean; subscription: Subscription | null }>
  /** Takes back a cancellation. At PayPal a cancellation is final, and this throws `UnsupportedOperation`: the buyer starts again. */
  resume(owner: string): Promise<Subscription>
  /** The page where the buyer changes the card. PayPal has none for you, and this throws `UnsupportedOperation`. */
  cardPage(request: { owner: string; returnUrl: string }): Promise<string>
  /** The page of the open invoice: to pay it with another card, or to confirm the payment for the bank. Null when nothing is open. */
  payPage(owner: string): Promise<string | null>
  /**
   * For every webhook event: `dispatch: async (event) => { await subscriptions.handle(event) }`. It asks the provider how the subscription is
   * now, so events can come twice, late and in any order. False means that the event isn't about a subscription of yours. Let its errors
   * through, so that the event comes again.
   */
  handle(event: ProviderEvent): Promise<boolean>
  /**
   * For a timer, every hour or more often. It ends what was not paid, finds what a lost webhook missed, and repeats what failed.
   * Returns how many subscriptions it looked at: `limit` at most, and 100 if you don't say otherwise.
   */
  check(options?: { limit?: number; onError?: OnCheckError }): Promise<number>
  /** Takes over a subscription that your app started without this store. Calling it again changes nothing. */
  adopt(request: { owner: string; plan: string; providerRef: string }): Promise<Subscription | null>
}

type Row = typeof subscriptions.$inferSelect
/** With `canceled`, the provider has just been told to end it later. */
type Asked = { news?: SubscriptionNews | undefined; timer?: boolean; canceled?: boolean }
type Saved = { endWanted: boolean; pages: string[] }
type StartClaim =
  | { kind: 'found'; found: Row; age: number }
  | { kind: 'mine'; mine: Row; customerRef: string | undefined; trialDays: number | undefined; firstPaymentAt: Date | undefined }

const DAY = 24 * 60 * 60_000
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const earlier = (a: Date, b: Date) => (a < b ? a : b)

/** Keeps the subscriptions of your owners, a team or a person each, and tells your app what they have. */
export function dbSubscriptions<S extends Schema>(db: SubscriptionDatabase<S>, options: SubscriptionOptions<S>): Subscriptions<S> {
  const { provider, ledger, onChange, graceDays = 3, onProblem = ({ message }) => { console.error(message) } } = options
  if (!(graceDays >= 1 && graceDays <= 60)) throw new InvalidRequestError('graceDays must be from 1 to 60', { field: 'graceDays' })

  /** One at a time for an owner, by the clock of the database. */
  function inTurn<T>(owner: string, work: (tx: PostgresTransaction<S>, at: Date) => Promise<T>): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.insert(owners).values({ owner }).onConflictDoNothing({ target: owners.owner })
      await tx.select({ owner: owners.owner }).from(owners).where(eq(owners.owner, owner)).for('update')
      const [clock] = await tx.execute<{ ms: number }>(sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`)
      return work(tx, new Date(Math.floor(Number(clock!.ms))))
    }, { isolationLevel: 'read committed' })
  }

  /** Grace is for a payment that can still come. */
  function activeUntil(row: Pick<Row, 'status' | 'paidUntil' | 'endsAt' | 'cutAt' | 'endWanted'>): Date | null {
    if (!row.paidUntil) return null
    if (row.cutAt) return earlier(row.paidUntil, row.cutAt)
    if (row.status === 'ended' || row.endWanted === 'second' || (row.endsAt && row.endsAt <= row.paidUntil)) return row.paidUntil
    const late = new Date(row.paidUntil.getTime() + graceDays * DAY)
    return row.endsAt ? earlier(late, row.endsAt) : late
  }

  /**
   * Of the active ones, the one that goes on: whoever cancels at PayPal and buys another plan gets the new one at once, and the rest
   * of the old one after it. Then the one that lasts longest, or else the newest.
   */
  function best(rows: readonly Row[], at: Date): Row | undefined {
    const until = (row: Row) => (row.activeUntil && row.activeUntil > at ? row.activeUntil.getTime() : 0)
    return rows.filter((row) => row.agreedAt).sort((a, b) =>
      Number(until(b) > 0) - Number(until(a) > 0) || Number(a.closedAt !== null) - Number(b.closedAt !== null)
      || until(b) - until(a) || b.createdAt.getTime() - a.createdAt.getTime())[0]
  }

  function show(row: Row, at: Date): Subscription {
    const { owner, plan, seats, status, endsAt, nextPlan, nextSeats, provider, providerRef } = row
    return {
      owner, plan, seats, status, endsAt, nextPlan, nextSeats, provider, providerRef,
      paymentRef: row.paidRef,
      active: row.activeUntil !== null && row.activeUntil > at,
      paidUntil: row.paidUntil && row.cutAt ? earlier(row.paidUntil, row.cutAt) : row.paidUntil,
      activeUntil: row.activeUntil,
    }
  }

  async function report(tx: PostgresTransaction<S>, owner: string, at: Date): Promise<void> {
    const row = best(await tx.select().from(subscriptions).where(eq(subscriptions.owner, owner)), at)
    if (!row) return
    const subscription = show(row, at)
    const { plan, seats, status, active, paidUntil, activeUntil, endsAt, nextPlan, nextSeats } = subscription
    const reported = JSON.stringify({ plan, active, seats, status, paidUntil, activeUntil, endsAt, nextPlan, nextSeats })
    const [told] = await tx.select().from(owners).where(eq(owners.owner, owner))
    // An owner who never had anything keeps what your app gave them.
    if (told?.reported === reported || (!told?.reported && !active)) return
    await tx.update(owners).set({ reported, activeUntil: active ? activeUntil : null }).where(eq(owners.owner, owner))
    const before = told?.reported ? JSON.parse(told.reported) as { plan: string; active: boolean } : { plan: null, active: false }
    await onChange(tx, subscription, { plan: before.plan, active: before.active })
  }

  // ── What the provider says ─────────────────────────────────────────────────

  /** Nobody agreed to this one. */
  const close = (id: string, olderThan: string = '0 seconds') => db.update(subscriptions).set({ closedAt: now }).where(and(
    eq(subscriptions.id, id), isNull(subscriptions.closedAt), isNull(subscriptions.agreedAt),
    sql`${subscriptions.createdAt} <= now() - ${olderThan}::interval`,
  ))

  /** The page can't be used any more, so the timer doesn't have to look at it again. */
  const forget = (id: string) => db.update(subscriptions).set({ status: 'ended', closedAt: sql`coalesce(${subscriptions.closedAt}, ${now})` })
    .where(and(eq(subscriptions.id, id), isNull(subscriptions.agreedAt)))

  async function ask(row: Row, news: SubscriptionNews | undefined): Promise<SubscriptionReading | undefined> {
    let ref = row.providerRef
    if (!ref) {
      if (!row.startRef) {
        await close(row.id, '10 minutes')
        return undefined
      }
      // Another start has replaced a closed one. That can have been at the other provider, or its page couldn't be closed then.
      const start = await (row.closedAt ? provider.closeStart(row.startRef) : provider.readStart(row.startRef))
      if (start.kind === 'gone') await forget(row.id)
      if (start.kind !== 'agreed') return undefined
      ref = start.providerRef
    }
    const reading = await provider.read(ref, news).catch(async (error: unknown) => {
      // PayPal forgets a page that nobody used.
      await close(row.id, '4 days')
      throw error
    })
    if (reading.status !== 'waiting') return reading
    await close(row.id, '4 days')
    return undefined
  }

  /** Before the change is saved and apart from it: an error in `onChange` must not keep money out of the ledger. */
  async function book(row: Row, { providerRef: subscriptionId, payments }: SubscriptionReading, news: SubscriptionNews | undefined): Promise<void> {
    const isOurs = (at: Date) => !row.adoptedAt || at >= row.adoptedAt
    const refund = (paymentRef: string, currency: string, { refundRef, amount, requestKey, failed }: { refundRef: string; amount: bigint; requestKey?: string | undefined; failed?: boolean | undefined }) =>
      (failed ? confirmRefundFailed : confirmRefund)(idempotencyKey(['refund', paymentRef, refundRef]), {
        chargeKey: paymentRef, providerChargeId: paymentRef, providerRef: refundRef, amount, currency, ...(requestKey ? { requestKey } : {}),
      }, { ledger })

    for (const { paymentRef, amount, currency, paidAt, refunds } of payments) {
      if (isOurs(paidAt)) {
        const at = paidAt.toISOString()
        await confirmSettlement(paymentRef, {
          amount, currency, providerRef: paymentRef, provider: provider.provider, subscriptionId, period: at.slice(0, 7), paidAt: at,
        }, { ledger })
      }
      for (const one of refunds) if (isOurs(one.at)) await refund(paymentRef, currency, one)
    }
    if (news?.refund) await refund(news.refund.paymentRef, news.refund.currency, news.refund)
  }

  async function reportProblems(row: Row, reading: SubscriptionReading, { news, timer }: Asked): Promise<void> {
    const about = { owner: row.owner, provider: provider.provider, providerRef: reading.providerRef }
    const paid = (payment: SubscriptionPayment) => ({ paymentRef: payment.paymentRef, amount: payment.amount, currency: payment.currency })
    if (provider.planOf(reading.priceRef) === undefined && row.unknownPrice !== reading.priceRef) {
      await onProblem({ ...about, kind: 'unknown_price', message: `Subscription ${reading.providerRef} of ${row.owner} has the price ${reading.priceRef}, which belongs to no plan. The owner keeps "${row.plan}"` })
    }
    const last = newest(reading.payments)
    const over = row.cutAt ?? (row.status === 'ended' ? row.closedAt : null)
    if (last && over && last.paymentRef !== row.paidRef && last.paidAt > over) {
      await onProblem({ ...about, ...paid(last), kind: 'payment_after_end', message: `Payment ${last.paymentRef} (${last.amount} ${last.currency} in the smallest unit) came after subscription ${reading.providerRef} of ${row.owner} had ended. Send it back` })
    }
    if (news?.refundFailed) {
      await onProblem({ ...about, ...(news.paymentRef ? { paymentRef: news.paymentRef } : {}), kind: 'refund_failed', message: `A refund for subscription ${reading.providerRef} of ${row.owner} failed. You have the money, and the buyer waits for it` })
    }
    if (!timer) return
    for (const payment of reading.payments) {
      if (row.adoptedAt && payment.paidAt < row.adoptedAt) continue
      if (!payment.refunded || payment.refunds.length > 0 || Object.values(row.refunds).some(([ref]) => ref === payment.paymentRef)) continue
      await onProblem({ ...about, ...paid(payment), kind: 'refund_not_booked', message: `Payment ${payment.paymentRef} (${payment.amount} ${payment.currency} in the smallest unit) of ${row.owner} went back, and no message said so. Look for its refund, and book it` })
    }
  }

  /** Saves the answer, unless a question that was asked later has been answered already. Null means that the provider has to be asked again. */
  function save(row: Row, reading: SubscriptionReading, { news, canceled }: Asked): Promise<Saved | null> {
    return inTurn(row.owner, async (tx, at) => {
      const all = await tx.select().from(subscriptions).where(eq(subscriptions.owner, row.owner))
      const old = all.find(({ id }) => id === row.id)
      if (!old) return { endWanted: false, pages: [] }
      const told = news?.refund
      const refunds: Row['refunds'] = told ? { ...old.refunds, [told.refundRef]: [told.paymentRef, told.amount.toString()] } : old.refunds
      if (row.asked <= old.answered) {
        if (told) await tx.update(subscriptions).set({ refunds }).where(eq(subscriptions.id, old.id))
        return told || news?.payment ? null : { endWanted: false, pages: [] }
      }

      const { status, priceRef, seats } = reading
      const agreed = old.agreedAt !== null || status !== 'ended' || reading.payments.length > 0
      const last = newest(reading.payments)
      const paidLater = provider.changeIsPaid === 'next_payment'
      // PayPal can still say how it was before the last payment, and that one was paid all the same.
      const behind = paidLater && old.paidRef !== null && old.paidUntil !== null && reading.paidUntil !== undefined && reading.paidUntil < old.paidUntil
        && !reading.payments.some(({ paymentRef }) => paymentRef === old.paidRef)
      const cutAt = old.cutAt ?? (!behind && allWentBack(reading, refunds, old.adoptedAt) ? at : null)
      const isLater = old.endWanted === 'later'
      const isDone = status === 'ended' || (isLater && canceled && reading.endsAt !== undefined)
      let endWanted = cutAt && status !== 'ended' && (isLater || !old.endWanted) ? 'cut' as const : isDone ? null : old.endWanted
      let closedAt = status === 'ended' || (endWanted && endWanted !== 'later') ? old.closedAt ?? at : old.closedAt
      const pages: string[] = []

      // The first time that the buyer agreed here, or a page that was replaced and used all the same.
      if (!closedAt || (status !== 'ended' && !endWanted)) {
        const others = all.filter((other) => other.id !== old.id && !other.closedAt)
        if (others.some((other) => other.agreedAt)) {
          endWanted = 'second'
          closedAt ??= at
        } else {
          closedAt = null
          if (others.length > 0) await tx.update(subscriptions).set({ closedAt: at }).where(inArray(subscriptions.id, others.map(({ id }) => id)))
          pages.push(...others.flatMap((other) => (other.startRef && other.provider === provider.provider ? [other.startRef] : [])))
        }
      }

      const known = provider.planOf(priceRef)
      const plan = known ?? old.plan
      const changed = priceRef !== old.priceRef || seats !== old.seats
      // Nothing new was paid, so a new rhythm or a new price doesn't change what the last payment paid for.
      const asPaid = paidLater && (behind || !last || last.paymentRef === old.paidRef)
      const waits = asPaid && changed && old.paidRef !== null
      const next = {
        status, cutAt, endWanted, closedAt, refunds,
        ...(waits ? {} : { plan, priceRef, seats }),
        ...(waits && (plan !== old.plan || seats !== old.seats) ? { nextPlan: plan, nextSeats: seats } : { nextPlan: null, nextSeats: null }),
        providerRef: reading.providerRef,
        customerRef: reading.customerRef ?? old.customerRef,
        paidUntil: asPaid && old.paidUntil ? old.paidUntil : reading.paidUntil ?? old.paidUntil,
        endsAt: status === 'ended' ? null : reading.endsAt ?? null,
        paidRef: (behind ? undefined : last?.paymentRef) ?? old.paidRef,
        unknownPrice: known === undefined ? priceRef : null,
        agreedAt: agreed ? old.agreedAt ?? at : null,
        answered: row.asked,
      }
      await tx.update(subscriptions).set({ ...next, activeUntil: activeUntil(next) }).where(eq(subscriptions.id, old.id))
      await report(tx, row.owner, at)
      return { endWanted: endWanted !== null, pages }
    })
  }

  async function read(id: string, asked: Asked = {}): Promise<{ reading: SubscriptionReading; saved: Saved } | undefined> {
    for (let tries = 0; tries < 20; tries++) {
      const [row] = await db.update(subscriptions).set({ asked: sql`${subscriptions.asked} + 1`, checkedAt: now }).where(eq(subscriptions.id, id)).returning()
      const reading = row && await ask(row, asked.news)
      if (!row || !reading) return undefined
      await book(row, reading, asked.news)
      await reportProblems(row, reading, asked)
      const saved = await save(row, reading, asked)
      if (saved) return { reading, saved }
    }
    throw new Error(`subscription ${id} is changing all the time`)
  }

  async function sync(id: string, asked?: Asked): Promise<SubscriptionReading | undefined> {
    const done = await read(id, asked)
    if (!done) return undefined
    // Another page of this owner that is still open. One that can't be closed is noticed when somebody uses it.
    for (const page of done.saved.pages) await provider.closeStart(page).catch(() => undefined)
    if (done.saved.endWanted) await end(id)
    return done.reading
  }

  /** The row says that it has to end, so the timer repeats this when it fails. */
  async function end(id: string): Promise<void> {
    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, id))
    if (!row?.providerRef || !row.endWanted) return
    const { owner, providerRef } = row
    if (row.endWanted === 'second') {
      await onProblem({
        kind: 'second_subscription', owner, provider: provider.provider, providerRef, ...(row.paidRef ? { paymentRef: row.paidRef } : {}),
        message: `${owner} agreed to a second subscription, ${providerRef}. It is ended now. If it was paid, send the money back`,
      })
    }
    const isLater = row.endWanted === 'later' && (row.status === 'active' || row.status === 'trial')
    if (isLater && provider.endLater) await provider.endLater(providerRef)
    else await provider.end(providerRef)
    await read(id, { canceled: true })
  }

  // ── What the owner has ─────────────────────────────────────────────────────

  async function get(owner: string): Promise<Subscription | null> {
    const rows = await db.select().from(subscriptions).where(eq(subscriptions.owner, owner))
    if (rows.length === 0) return null
    const [clock] = await db.execute<{ ms: number }>(sql`SELECT (extract(epoch FROM now()) * 1000)::float8 AS ms`)
    const at = new Date(Number(clock!.ms))
    const row = best(rows, at)
    return row ? show(row, at) : null
  }

  const openRow = async (owner: string) => (await db.select().from(subscriptions)
    .where(and(eq(subscriptions.owner, owner), isNull(subscriptions.closedAt)))).sort((a, b) => Number(b.agreedAt !== null) - Number(a.agreedAt !== null))[0]

  /** The subscription that goes on, as the provider has it now. */
  async function goingOn(owner: string): Promise<{ row: Row & { providerRef: string }; reading: SubscriptionReading }> {
    const found = await openRow(owner)
    if (found && found.provider !== provider.provider) {
      throw new SubscriptionError('NO_SUBSCRIPTION', `the subscription of ${owner} is at ${found.provider}, and not at ${provider.provider}`, { owner })
    }
    const reading = found && await sync(found.id)
    const row = reading && await openRow(owner)
    if (!reading || !row?.providerRef || !row.agreedAt) throw new SubscriptionError('NO_SUBSCRIPTION', `${owner} has no subscription`, { owner })
    return { row: { ...row, providerRef: row.providerRef }, reading }
  }

  async function nowOf(owner: string): Promise<Subscription> {
    const subscription = await get(owner)
    if (!subscription) throw new SubscriptionError('NO_SUBSCRIPTION', `${owner} has no subscription`, { owner })
    return subscription
  }

  function check(owner: unknown, seats?: unknown): void {
    if (typeof owner !== 'string' || !owner.trim()) throw new InvalidRequestError('owner must not be empty', { field: 'owner' })
    if (seats !== undefined && !(Number.isSafeInteger(seats) && Number(seats) > 0 && Number(seats) <= 1_000_000)) throw new InvalidRequestError('seats must be a whole number from 1 on', { field: 'seats' })
  }

  /** Saves a start before the provider hears of it, or finds the one that is open. */
  function claimStart(request: { owner: string; plan: string; priceRef: string; seats: number; trialDays: number | undefined }): Promise<StartClaim> {
    const { owner, plan, priceRef, seats, trialDays } = request
    return inTurn(owner, async (tx, at) => {
      const rows = await tx.select().from(subscriptions).where(eq(subscriptions.owner, owner))
      const open = rows.filter((row) => !row.closedAt)
      const found = open.find((row) => row.agreedAt) ?? open[0]
      if (found) return { kind: 'found', found, age: at.getTime() - found.createdAt.getTime() }
      const before = rows.filter((row) => row.agreedAt)
      const paid = before.flatMap((row) => (row.plan === plan && row.seats >= seats && row.activeUntil && row.activeUntil > at ? [row.activeUntil] : []))
      const customerRef = before.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).find((row) => row.provider === provider.provider && row.customerRef)?.customerRef
      const [mine] = await tx.insert(subscriptions).values({ owner, provider: provider.provider, plan, priceRef, seats, status: 'waiting', createdAt: at, checkedAt: at }).returning()
      return {
        kind: 'mine',
        mine: mine!,
        customerRef: customerRef ?? undefined,
        trialDays: before.length === 0 ? trialDays : undefined,
        firstPaymentAt: paid.sort((a, b) => b.getTime() - a.getTime())[0],
      }
    })
  }

  return {
    async start({ owner, plan, seats = 1, price, trialDays, email, returnUrl, cancelUrl }) {
      check(owner, seats)
      if (trialDays !== undefined && !(Number.isInteger(trialDays) && trialDays >= 1 && trialDays <= 730)) throw new InvalidRequestError('trialDays must be a whole number from 1 to 730', { field: 'trialDays' })
      const priceRef = provider.priceOf(plan, price)
      for (let tries = 0; tries < 100; tries++) {
        const claim = await claimStart({ owner, plan, priceRef, seats, trialDays })
        if (claim.kind === 'mine') {
          const { mine: { id }, customerRef, firstPaymentAt } = claim
          let page
          try {
            page = await provider.start({ key: id, owner, priceRef, seats, trialDays: claim.trialDays, firstPaymentAt, customerRef, email, returnUrl, cancelUrl })
          } catch (error) {
            // Nobody has seen a page, so nobody can agree to this one.
            await close(id)
            throw error
          }
          const [kept] = await db.update(subscriptions).set({ startRef: page.startRef, ...(page.providerRef ? { providerRef: page.providerRef } : {}) }).where(eq(subscriptions.id, id)).returning()
          if (kept && !kept.closedAt) return { url: page.url }
          // It took so long that another click has started a new one.
          await provider.closeStart(page.startRef).catch(() => undefined)
          continue
        }

        const { found, age } = claim
        if (found.agreedAt) throw new SubscriptionError('ALREADY_SUBSCRIBED', `${owner} has a subscription already`, { owner })
        if (found.provider !== provider.provider || age > 4 * DAY) {
          await close(found.id)
          continue
        }
        if (!found.startRef) {
          // Another click is asking the provider now, or it crashed.
          if (age > 20_000) await close(found.id)
          else await new Promise<void>((resolve) => { setTimeout(resolve, 250) })
          continue
        }
        const same = found.plan === plan && found.priceRef === priceRef && found.seats === seats
        const page = same ? await provider.readStart(found.startRef) : await provider.closeStart(found.startRef)
        if (page.kind === 'open' && same) return { url: page.url }
        if (page.kind === 'agreed') await sync(found.id)
        else await close(found.id)
      }
      throw new SubscriptionError('SUBSCRIPTION_BUSY', `another request is starting a subscription for ${owner}`, { owner })
    },

    get,

    async refresh(owner) {
      const rows = await db.select().from(subscriptions).where(and(
        eq(subscriptions.owner, owner), eq(subscriptions.provider, provider.provider), or(isNull(subscriptions.closedAt), isNotNull(subscriptions.endWanted)),
      ))
      for (const { id } of rows) await sync(id)
      return get(owner)
    },

    async change({ owner, plan, seats, price, returnUrl, cancelUrl }) {
      check(owner, seats)
      const { row, reading } = await goingOn(owner)
      if (row.status !== 'active' && row.status !== 'trial') {
        throw new SubscriptionError('SUBSCRIPTION_NOT_PAID', `the subscription of ${owner} can't change before it is paid`, { owner })
      }
      // Whoever only adds seats keeps the price they have.
      const has = provider.planOf(reading.priceRef) ?? row.plan
      const priceRef = price !== undefined || (plan !== undefined && plan !== has) ? provider.priceOf(plan ?? has, price) : reading.priceRef
      const count = seats ?? reading.seats
      if (priceRef !== reading.priceRef || count !== reading.seats) {
        const { url } = await provider.change({ providerRef: row.providerRef, priceRef, seats: count, returnUrl, cancelUrl })
        if (url) return { kind: 'confirm', url }
        await sync(row.id)
      }
      return { kind: 'changed', subscription: await nowOf(owner) }
    },

    async cancel({ owner, now: atOnce = false, alsoSave }) {
      check(owner)
      const log = async (tx: PostgresTransaction<S>, subscription: Subscription) => {
        for (const statement of await alsoSave?.(subscription, tx) ?? []) await tx.execute(statement)
      }
      const waiting = await openRow(owner)
      if (waiting && !waiting.agreedAt) {
        const page = waiting.startRef && waiting.provider === provider.provider ? await provider.closeStart(waiting.startRef) : undefined
        if (page?.kind === 'agreed') await sync(waiting.id)
        else await close(waiting.id)
      }

      if (atOnce) {
        const cut = await inTurn(owner, async (tx, at) => {
          const rows = await tx.select().from(subscriptions).where(and(eq(subscriptions.owner, owner), isNotNull(subscriptions.agreedAt), isNull(subscriptions.cutAt)))
          const running = rows.filter((row) => row.status !== 'ended' || (row.activeUntil && row.activeUntil > at))
          const until = best(running, at)
          for (const row of running) {
            const next = { status: row.status, paidUntil: row.paidUntil, endsAt: row.endsAt, cutAt: at, endWanted: row.status === 'ended' ? null : 'cut' as const }
            await tx.update(subscriptions).set({ ...next, closedAt: row.closedAt ?? at, activeUntil: activeUntil(next) }).where(eq(subscriptions.id, row.id))
          }
          await report(tx, owner, at)
          if (until) await log(tx, show(until, at))
          return running
        })
        for (const row of cut) if (row.provider === provider.provider) await end(row.id)
        return { canceled: cut.length > 0, subscription: await get(owner) }
      }

      const open = await openRow(owner)
      // Canceled before, or never agreed.
      if (!open?.providerRef) return { canceled: false, subscription: await get(owner) }
      if (open.provider !== provider.provider) {
        throw new SubscriptionError('NO_SUBSCRIPTION', `the subscription of ${owner} is at ${open.provider}, and not at ${provider.provider}`, { owner })
      }
      // Whoever has just paid a late invoice keeps what they paid for, also when its message isn't here yet.
      const reading = await sync(open.id)
      // Saved before the provider hears of it, so that one of two clicks cancels, and the entry in the log is there when the server stops.
      const canceled = await inTurn(owner, async (tx, at) => {
        const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.id, open.id))
        if (!row?.agreedAt || row.closedAt || row.endWanted) return false
        // An end that is further away than the next payment is no cancellation, unless another click has just made it.
        if (row.endsAt && (reading?.canceled || row.endsAt.getTime() !== reading?.endsAt?.getTime())) return false
        await tx.update(subscriptions).set({ endWanted: 'later' }).where(eq(subscriptions.id, row.id))
        await log(tx, show(row, at))
        return true
      })
      if (canceled) await end(open.id)
      return { canceled, subscription: await get(owner) }
    },

    async resume(owner) {
      check(owner)
      if (!provider.resume) throw new UnsupportedOperation('resume', provider.provider)
      const { row } = await goingOn(owner)
      if (row.endsAt) {
        await provider.resume(row.providerRef)
        await sync(row.id)
      }
      return nowOf(owner)
    },

    async cardPage({ owner, returnUrl }) {
      check(owner)
      if (!provider.cardPage) throw new UnsupportedOperation('cardPage', provider.provider)
      const { row } = await goingOn(owner)
      return provider.cardPage({ providerRef: row.providerRef, returnUrl })
    },

    async payPage(owner) {
      check(owner)
      return (await goingOn(owner)).reading.payUrl ?? null
    },

    async handle(event) {
      const news = await provider.newsOf(event)
      if (!news) return false
      const byRef = and(eq(subscriptions.provider, provider.provider), eq(subscriptions.providerRef, news.providerRef))
      let [row] = await db.select({ id: subscriptions.id }).from(subscriptions).where(byRef)
      if (!row) {
        // The event can be faster than the answer to our own request.
        const key = news.key === undefined ? (await provider.read(news.providerRef)).key : news.key
        if (!key || !UUID.test(key)) return false
        ;[row] = await db.update(subscriptions).set({ providerRef: news.providerRef })
          .where(and(eq(subscriptions.id, key), eq(subscriptions.provider, provider.provider), isNull(subscriptions.providerRef))).returning({ id: subscriptions.id })
        if (!row) [row] = await db.select({ id: subscriptions.id }).from(subscriptions).where(byRef)
        if (!row) return false
      }
      await sync(row.id, { news })
      return true
    },

    async check({ limit = 100, onError = logCheckError }: { limit?: number; onError?: OnCheckError } = {}) {
      let taken = 0
      for (; taken < limit; taken++) {
        const row = await takeDue(db, provider.provider)
        if (!row) break
        try {
          await sync(row.id, { timer: true })
        } catch (error) {
          await onError(error, { owner: row.owner, providerRef: row.providerRef })
        }
      }
      // Time ran out, and nobody told us anything.
      const over = await db.select({ owner: owners.owner }).from(owners).where(lt(owners.activeUntil, now)).orderBy(asc(owners.activeUntil)).limit(limit)
      for (const { owner } of over) {
        try {
          await inTurn(owner, (tx, at) => report(tx, owner, at))
        } catch (error) {
          await onError(error, { owner, providerRef: null })
        }
      }
      return taken
    },

    async adopt({ owner, plan, providerRef }) {
      check(owner)
      provider.priceOf(plan)
      const { priceRef, seats } = await provider.read(providerRef)
      const id = await inTurn(owner, async (tx, at) => {
        const byRef = and(eq(subscriptions.provider, provider.provider), eq(subscriptions.providerRef, providerRef))
        const [known] = await tx.select().from(subscriptions).where(byRef)
        if (known) {
          if (known.owner !== owner) throw new InvalidRequestError(`${providerRef} belongs to ${known.owner}`, { field: 'providerRef' })
          return known.id
        }
        const open = await tx.select().from(subscriptions).where(and(eq(subscriptions.owner, owner), isNull(subscriptions.closedAt), isNotNull(subscriptions.agreedAt)))
        // Otherwise this one would be ended as one too many.
        if (open.length > 0) throw new SubscriptionError('ALREADY_SUBSCRIBED', `${owner} has a subscription already`, { owner })
        // You say which plan it is, so a price that is in no plan is no surprise.
        const [row] = await tx.insert(subscriptions).values({
          owner, provider: provider.provider, providerRef, plan, priceRef, seats, status: 'waiting', unknownPrice: priceRef, createdAt: at, adoptedAt: at,
        }).returning()
        return row!.id
      })
      await sync(id)
      return get(owner)
    },
  }
}

const logCheckError: OnCheckError = (error, { owner, providerRef }) => { console.error(`The subscription ${providerRef} of ${owner} could not be checked`, error) }

/** The last payment. A list that is behind has older ones only, and they don't count here. */
const newest = (payments: readonly SubscriptionPayment[]): SubscriptionPayment | undefined =>
  payments.filter(({ current }) => current).sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())[0]

/**
 * A part that went back changes nothing, and neither does an earlier payment. What went back before the app handed the subscription over was
 * decided there, and the subscription went on.
 */
function allWentBack({ payments, paidOtherwise }: SubscriptionReading, told: Row['refunds'], since: Date | null): boolean {
  const paid = payments.filter(({ current, amount }) => current && amount > 0n)
  if (paid.length === 0 || paidOtherwise) return false
  const isNew = !since || paid.some(({ paymentRef, paidAt, refunds }) =>
    paidAt >= since || refunds.some((refund) => refund.at >= since) || Object.values(told).some(([ref]) => ref === paymentRef))
  return isNew && paid.every(({ paymentRef, amount, refunded, refunds }) => {
    if (refunded) return true
    const back = new Map(Object.entries(told).flatMap(([ref, [payment, part]]) => (payment === paymentRef ? [[ref, BigInt(part)] as const] : [])))
    for (const refund of refunds) {
      if (refund.failed) back.delete(refund.refundRef)
      else back.set(refund.refundRef, refund.amount)
    }
    return [...back.values()].reduce((sum, part) => sum + part, 0n) >= amount
  })
}

/**
 * Two timers at once take different ones. What is open, late or about to end gets its turn more often. What still has to be ended at the
 * provider comes first, because the buyer pays for it, and then the one that has waited longest beyond its turn.
 */
async function takeDue<S extends Schema>(db: SubscriptionDatabase<S>, provider: string): Promise<Row | undefined> {
  const { id, status, closedAt, endWanted, agreedAt, createdAt, checkedAt, paidUntil, activeUntil } = subscriptions
  const pause = sql`CASE
    WHEN ${endWanted} IS NOT NULL THEN interval '5 minutes'
    WHEN ${status} IN ('waiting', 'agreed') AND ${createdAt} > now() - interval '1 hour' THEN interval '10 minutes'
    WHEN ${status} IN ('waiting', 'agreed', 'late') OR (${status} IN ('trial', 'active') AND ${paidUntil} < now() + interval '1 hour') THEN interval '55 minutes'
    ELSE interval '1 day' END`
  const next = db.select({ id }).from(subscriptions)
    .where(and(
      eq(subscriptions.provider, provider),
      // The rest of the paid time can be refunded, and a page that was replaced can still be used for some days.
      or(isNull(closedAt), isNotNull(endWanted), sql`${activeUntil} > now()`, and(isNull(agreedAt), ne(status, 'ended'), sql`${createdAt} > now() - interval '4 days'`)),
      or(isNull(checkedAt), sql`${checkedAt} < now() - ${pause}`),
    ))
    .orderBy(sql`${endWanted} IS NULL`, sql`${checkedAt} + ${pause} NULLS FIRST`).limit(1).for('update', { skipLocked: true })
  const [row] = await db.update(subscriptions).set({ checkedAt: now }).where(eq(id, next)).returning()
  return row
}
