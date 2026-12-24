import { InvalidRequestError } from '../errors.js'
import type { ProviderEvent } from '../index.js'

/**
 * - `waiting`: the buyer was sent to the provider and hasn't agreed.
 * - `agreed`: the buyer agreed, and the first payment isn't there yet.
 * - `trial`, `active`
 * - `late`: a payment failed, and the provider tries again.
 * - `stopped`: the provider doesn't try any more, but the subscription can go on after a payment.
 * - `ended`: over for good. What was paid for stays until `paidUntil`.
 */
export type SubscriptionStatus = 'waiting' | 'agreed' | 'trial' | 'active' | 'late' | 'stopped' | 'ended'

export type SubscriptionRefund = {
  refundRef: string
  amount: bigint
  at: Date
  /** The buyer didn't get it, and you have the money back. */
  failed?: boolean
  /** The key that the refund was asked for with, if the provider knows it. */
  requestKey?: string
}

export type SubscriptionPayment = {
  paymentRef: string
  amount: bigint
  currency: string
  paidAt: Date
  /** It pays for the last period that was paid. */
  current: boolean
  /** All of it went back, as the provider says. */
  refunded: boolean
  refunds: readonly SubscriptionRefund[]
}

/** What the provider says now. */
export type SubscriptionReading = {
  providerRef: string
  /** The `key` of `start`. */
  key?: string | undefined
  status: SubscriptionStatus
  priceRef: string
  seats: number
  /** The end of the last period that was paid, or of the trial. Undefined when the provider doesn't say it. */
  paidUntil?: Date | undefined
  /** It was canceled, and ends then. */
  endsAt?: Date | undefined
  /** No other payment comes before `endsAt`. Without it, that can be a day that somebody chose, months away. */
  canceled?: boolean | undefined
  customerRef?: string | undefined
  /** The last payments, and the one that was asked for. */
  payments: readonly SubscriptionPayment[]
  /** Something else paid a part of the last period, such as a credit. No refund of `payments` is a refund of everything then. */
  paidOtherwise?: boolean | undefined
  /** Where the buyer pays an open invoice, or confirms it for the bank. */
  payUrl?: string | undefined
}

/** The page where the buyer agrees. `open` can still be used, and with `gone` nobody can agree any more. */
export type StartReading = { kind: 'open'; url: string } | { kind: 'agreed'; providerRef: string } | { kind: 'gone' }

/** Which subscription a webhook event is about. Everything else is read from the provider. */
export type SubscriptionNews = {
  providerRef: string
  /** Null when the event says that `start` didn't make this one. */
  key?: string | null | undefined
  paymentRef?: string | undefined
  /** For a provider whose list of payments can be behind its messages. */
  payment?: Omit<SubscriptionPayment, 'current' | 'refunded' | 'refunds'> | undefined
  /** For a provider that lists no refunds. */
  refund?: { paymentRef: string; refundRef: string; amount: bigint; currency: string; requestKey?: string | undefined } | undefined
  refundFailed?: boolean | undefined
}

export type StartRequest = {
  /** A new UUID for each start. The provider keeps it with the subscription. */
  key: string
  owner: string
  priceRef: string
  seats: number
  trialDays?: number | undefined
  /** Until then the owner has paid already. */
  firstPaymentAt?: Date | undefined
  customerRef?: string | undefined
  email?: string | undefined
  returnUrl: string
  cancelUrl: string
}

/** `stripeSubscriptions` and `paypalSubscriptions` are the two there are. */
export interface SubscriptionProvider {
  readonly provider: string
  /** When the price of a change is paid. With `next_payment` the owner keeps the plan they paid for until then. */
  readonly changeIsPaid: 'at_once' | 'next_payment'
  /** The price to sell. Throws for a plan or a price that isn't yours. */
  priceOf(plan: string, price?: string): string
  planOf(priceRef: string): string | undefined
  start(request: StartRequest): Promise<{ startRef: string; providerRef?: string | undefined; url: string }>
  readStart(startRef: string): Promise<StartReading>
  /** Closes the page if the provider can do that, and says how it is afterwards. */
  closeStart(startRef: string): Promise<StartReading>
  read(providerRef: string, news?: SubscriptionNews): Promise<SubscriptionReading>
  /** With `url` the change counts only once the buyer agreed or paid there. */
  change(request: { providerRef: string; priceRef: string; seats: number; returnUrl: string; cancelUrl: string }): Promise<{ url?: string | undefined }>
  /** Takes no more payments. A subscription that has ended already is no error. */
  end(providerRef: string): Promise<void>
  /** Ends it when the paid time is over. Without this, `end` does it now, and the store keeps the paid time. */
  endLater?(providerRef: string): Promise<void>
  /** Takes back `endLater`. */
  resume?(providerRef: string): Promise<void>
  /** Where the buyer changes the card. */
  cardPage?(request: { providerRef: string; returnUrl: string }): Promise<string>
  /** Undefined for an event that isn't about a subscription. */
  newsOf(event: ProviderEvent): Promise<SubscriptionNews | undefined>
}

/**
 * Your plans, and the provider's IDs for them. The first one of a plan is sold. The others are prices that some people still pay, or
 * another period such as a year.
 */
export type PlanPrices = Readonly<Record<string, string | readonly [string, ...string[]]>>

export function planPrices(plans: PlanPrices): Pick<SubscriptionProvider, 'priceOf' | 'planOf'> {
  const prices = new Map<string, readonly string[]>()
  const names = new Map<string, string>()
  for (const [plan, given] of Object.entries(plans)) {
    const list = typeof given === 'string' ? [given] : given
    if (list.length === 0) throw new InvalidRequestError(`the plan "${plan}" has no price`, { field: 'plans' })
    for (const price of list) {
      if (typeof price !== 'string' || !price.trim()) throw new InvalidRequestError(`a price of the plan "${plan}" is empty`, { field: 'plans' })
      const other = names.get(price)
      if (other !== undefined) throw new InvalidRequestError(`${price} belongs to "${other}" and to "${plan}"`, { field: 'plans' })
      names.set(price, plan)
    }
    prices.set(plan, list)
  }
  if (prices.size === 0) throw new InvalidRequestError('plans needs at least one plan with its price', { field: 'plans' })
  return {
    planOf: (priceRef) => names.get(priceRef),
    priceOf(plan, price) {
      const list = prices.get(plan)
      if (!list) throw new InvalidRequestError(`there is no plan "${plan}"`, { field: 'plan' })
      if (price !== undefined && !list.includes(price)) throw new InvalidRequestError(`${price} is no price of the plan "${plan}"`, { field: 'price' })
      return price ?? list[0]!
    },
  }
}
