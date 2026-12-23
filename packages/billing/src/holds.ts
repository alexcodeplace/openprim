import { InvalidAmountError } from './errors.js'
import type { ChargeRequest, ProviderEvent } from './index.js'

/** Which hold you mean. Save `providerRef` when you start it, and keep it: it stays the same when a hold is renewed. */
export type HoldRef = { chargeKey: string; providerRef: string; amount: bigint; currency: string }

/** Amounts are in the smallest unit: 5000n is 50.00 EUR. */
export type HoldRequest = Omit<ChargeRequest, 'amount'> & { amount: bigint }

export type Hold =
  /** The buyer has to approve it: give `clientSecret` to Stripe's form, or send the buyer there for PayPal. */
  | { kind: 'waiting'; clientSecret: string }
  /** The provider still works on it. Ask again later. `amount` is there when it's a capture. */
  | { kind: 'pending'; amount?: bigint }
  /**
   * The money is reserved. Until `safeUntil` the provider keeps it for you, and at `endsAt` the hold is over. Stripe names both
   * only for cards. `renewalRefused` is PayPal's reason why `captureHold` could not renew an old hold, and took nothing.
   */
  | { kind: 'held'; safeUntil?: Date; endsAt?: Date; renewalRefused?: string }
  /** You have the money. Save it with your order. `captureRef` is the `providerChargeId` for a refund. */
  | { kind: 'captured'; captureRef: string; amount: bigint; currency: string }
  /**
   * The money is free again: you released it, the time ran out, or PayPal refused to pay it out. PayPal says so for an order it has
   * forgotten, too.
   */
  | { kind: 'released' }

export interface HoldProvider {
  /**
   * Reserves money. After a lost answer, the same `chargeKey` gives the same hold, for as long as the provider remembers the key: six
   * hours at PayPal, a day at Stripe. Once you have saved `providerRef`, call `checkHold` instead.
   */
  startHold(request: HoldRequest): Promise<{ providerRef: string; clientSecret: string }>
  /** What is true now. Call it on the return page, for a webhook and from a timer: PayPal reserves the money only then. */
  checkHold(ref: HoldRef): Promise<Hold>
  /**
   * Takes all of it or a part, once. The rest goes back to the buyer. Repeat it after an error: it returns the first capture. Hand
   * the goods over only when the result is `captured`.
   *
   * PayPal keeps the money safe for three days. After that, this renews the hold first. When PayPal refuses, you get `held` with
   * `renewalRefused`, and can try your luck with `withoutGuarantee`.
   */
  captureHold(ref: HoldRef, amount: bigint, options?: { withoutGuarantee?: boolean }): Promise<Hold>
  /**
   * Gives all of it back. A captured hold stays `captured`: refund it instead. `waiting` comes back for a PayPal order that nobody
   * has approved. Nothing is reserved then, and nothing will be as long as you don't call `checkHold` for it. When the buyer approves
   * it later, call this again. After `pending`, call it again later.
   */
  releaseHold(ref: HoldRef): Promise<Hold>
  /** The `providerRef` of the hold that a webhook event is about. Call `checkHold` for it. */
  holdRefOf(event: ProviderEvent): string | undefined
}

/** The key belongs to a hold or a capture with another amount or currency. Nothing was taken or reserved. */
export class HoldConflictError extends Error {
  get publicError() { return { code: 'HOLD_CONFLICT', status: 409 } }
  override readonly name = 'HoldConflictError'
  readonly code = 'HOLD_CONFLICT' as const
  readonly httpStatus = 409 as const

  constructor(readonly context: { chargeKey: string; asked: string; found: string }) {
    super(`"${context.chargeKey}" was asked for with ${context.asked}, but there is one with ${context.found}`)
  }
}

export function isHoldConflictError(error: unknown): error is HoldConflictError {
  return (error as { code?: unknown } | null | undefined)?.code === 'HOLD_CONFLICT'
}

/** There is no money to take: the buyer hasn't approved the hold, or it was released or ran out. */
export class HoldUnavailableError extends Error {
  get publicError() { return { code: 'HOLD_UNAVAILABLE', status: 409 } }
  override readonly name = 'HoldUnavailableError'
  readonly code = 'HOLD_UNAVAILABLE' as const
  readonly httpStatus = 409 as const

  constructor(readonly context: { chargeKey: string; hold: 'waiting' | 'released' }) {
    super(`"${context.chargeKey}" has no money to capture: the hold is ${context.hold}`)
  }
}

export function isHoldUnavailableError(error: unknown): error is HoldUnavailableError {
  return (error as { code?: unknown } | null | undefined)?.code === 'HOLD_UNAVAILABLE'
}

/** What a provider can do. `state` is what it needs from its own reading. */
export type HoldCalls<State> = {
  startHold: HoldProvider['startHold']
  read(ref: HoldRef): Promise<{ hold: Hold; state: State }>
  capture(ref: HoldRef, amount: bigint, state: State, withoutGuarantee: boolean): Promise<Hold>
  /** Null when there is nothing to free. */
  release(ref: HoldRef, state: State): Promise<Hold | null>
  holdRefOf: HoldProvider['holdRefOf']
}

/** The rules that are the same for every provider. */
export function holdProvider<State>({ startHold, read, capture, release, holdRefOf }: HoldCalls<State>): HoldProvider {
  /** Another call may have been faster, or an answer got lost. So after an error, see what happened. */
  const orWhatHappened = (ref: HoldRef) => async (error: unknown): Promise<Hold> => {
    const { hold } = await read(ref).catch(() => { throw error })
    if (hold.kind === 'held' || hold.kind === 'waiting') throw error
    return hold
  }
  const capturedAs = (ref: HoldRef, amount: bigint, hold: Hold): Hold => {
    if ((hold.kind === 'captured' || hold.kind === 'pending') && hold.amount !== undefined && hold.amount !== amount) {
      throw new HoldConflictError({ chargeKey: ref.chargeKey, asked: money(amount, ref.currency), found: money(hold.amount, ref.currency) })
    }
    return hold
  }
  return {
    startHold,
    holdRefOf,
    checkHold: async (ref) => (await read(ref)).hold,
    async captureHold(ref, amount, { withoutGuarantee = false } = {}) {
      if (typeof amount !== 'bigint' || amount <= 0n || amount > ref.amount) {
        throw new InvalidAmountError(`a hold of ${money(ref.amount, ref.currency)} cannot be captured with ${amount}`, { value: String(amount), field: 'amount' })
      }
      const { hold, state } = await read(ref)
      if (hold.kind === 'waiting' || hold.kind === 'released') throw new HoldUnavailableError({ chargeKey: ref.chargeKey, hold: hold.kind })
      if (hold.kind !== 'held') return capturedAs(ref, amount, hold)
      return capturedAs(ref, amount, await capture(ref, amount, state, withoutGuarantee).catch(orWhatHappened(ref)))
    },
    async releaseHold(ref) {
      const { hold, state } = await read(ref)
      if (hold.kind === 'captured' || hold.kind === 'released') return hold
      return await release(ref, state).catch(orWhatHappened(ref)) ?? hold
    },
  }
}

/** The providers take plain numbers. */
export function plainAmount(amount: bigint, what: string): number {
  if (typeof amount !== 'bigint' || amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new InvalidAmountError(`${what} needs a positive amount, such as 5000n`, { value: String(amount), field: 'amount' })
  }
  return Number(amount)
}

export const money = (amount: number | bigint, currency: string): string => `${amount} ${currency.toUpperCase()}`

/** Compares what the provider has with what was asked for. */
export function assertSameHold(ref: Omit<HoldRef, 'providerRef'>, amount: number | bigint, currency: string): void {
  const [asked, found] = [money(ref.amount, ref.currency), money(amount, currency)]
  if (asked !== found) throw new HoldConflictError({ chargeKey: ref.chargeKey, asked, found })
}
