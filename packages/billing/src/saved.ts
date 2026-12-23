import type { Schema } from '@openprim/db'
import { ChargeIntentPendingError } from './errors.js'
import { money, plainAmount } from './holds.js'
import { type ChargeRequest, confirmSettlement, type IntentStore, type LedgerDbBag, type ProviderEvent } from './index.js'

/** Which saving you mean. Keep it when you start one. */
export type SaveRef = { saveKey: string; providerRef: string; customerRef: string }

/** Save it with your user. `label` is for the page: "Visa 4242", or "PayPal j***@example.com". */
export type SavedMethod = { customerRef: string; methodRef: string; label: string }

/** What a call needs to find the method. */
export type SavedMethodRef = Omit<SavedMethod, 'label'>

export type Saving =
  /** The buyer has to agree: give `clientSecret` to Stripe's form, or send the buyer there for PayPal. */
  | { kind: 'waiting'; clientSecret: string }
  /** The provider still works on it. Ask again later. */
  | { kind: 'pending' }
  | ({ kind: 'saved' } & SavedMethod)
  /** Nothing was saved, and nothing will be. Start again with a new `saveKey`. */
  | { kind: 'failed' }

/** Amounts are in the smallest unit: 5000n is 50.00 EUR. */
export type SavedChargeRequest = Omit<ChargeRequest, 'amount'> & { amount: bigint } & SavedMethodRef

/** Which charge you mean. Save `providerRef` when you start it. */
export type SavedChargeRef = { chargeKey: string; providerRef: string; amount: bigint; currency: string }

export type SavedCharge =
  /** Nothing was taken so far. Call `charge`. */
  | { kind: 'started' }
  /**
   * The bank wants the buyer: give `clientSecret` to Stripe's form, or send the buyer there for PayPal. The buyer can pay from now
   * on, so don't start another charge for the same thing. After the approval at PayPal, call `charge` again.
   */
  | { kind: 'waiting'; clientSecret: string }
  /** The provider still works on it, for a direct debit for days. Ask again later. */
  | { kind: 'pending'; amount?: bigint }
  /** You have the money. Save it with your order. `captureRef` is the `providerChargeId` for a refund. */
  | { kind: 'captured'; captureRef: string; amount: bigint; currency: string }
  /** Nothing was taken. `code` is the provider's reason. Use a new `chargeKey` for the next try. */
  | { kind: 'declined'; code: string }

export interface SavedProvider {
  /**
   * Asks the buyer to save a payment method. Pass the `customerRef` of a buyer who has one already. After a lost answer, the same
   * `saveKey` gives the same saving, for three hours at PayPal and a day at Stripe.
   */
  startSave(request: { saveKey: string; customerRef?: string | undefined }): Promise<{ providerRef: string; customerRef: string; clientSecret: string }>
  /** What is true now. Call it on the return page and from a timer: PayPal saves the method only then, within three days. */
  checkSave(ref: SaveRef): Promise<Saving>
  /**
   * Prepares a charge and takes nothing. After a lost answer, the same `chargeKey` gives the same charge, for six hours at PayPal and
   * a day at Stripe. Save `providerRef` before you call `charge`, so that only one of them ever takes money.
   */
  startCharge(request: SavedChargeRequest): Promise<{ providerRef: string }>
  /** What is true now. PayPal doesn't keep every refusal, so a declined charge can be `started` there. */
  checkCharge(ref: SavedChargeRef): Promise<SavedCharge>
  /** Takes the money, once. Repeat it after an error, also days later. It tells the provider that the buyer isn't there. */
  charge(ref: SavedChargeRef): Promise<SavedCharge>
  /** Forgets the payment method at the provider. */
  removeMethod(method: SavedMethodRef): Promise<void>
  /** The `providerRef` of the payment that a webhook event is about. If it's one of your charges, call `charge` or `checkCharge`. */
  chargeRefOf(event: ProviderEvent): string | undefined
  /** The `methodRef` that is gone, from a webhook event. Buyers can remove it at PayPal, too. */
  removedMethodOf(event: ProviderEvent): string | undefined
}

/** The key belongs to a charge or a saving with other details. This call took nothing. */
export class SavedConflictError extends Error {
  get publicError() { return { code: 'SAVED_CONFLICT', status: 409 } }
  override readonly name = 'SavedConflictError'
  readonly code = 'SAVED_CONFLICT' as const
  readonly httpStatus = 409 as const

  constructor(readonly context: { key: string; asked: string; found: string }) {
    super(`"${context.key}" was asked for with ${context.asked}, but there is one with ${context.found}`)
  }
}

export function isSavedConflictError(error: unknown): error is SavedConflictError {
  return (error as { code?: unknown } | null | undefined)?.code === 'SAVED_CONFLICT'
}

/** The customer has no such payment method: it was removed, or it belongs to somebody else. */
export class MethodGoneError extends Error {
  get publicError() { return { code: 'METHOD_GONE', status: 410 } }
  override readonly name = 'MethodGoneError'
  readonly code = 'METHOD_GONE' as const
  readonly httpStatus = 410 as const

  constructor(readonly context: { methodRef: string }) {
    super(`the customer has no saved payment method ${context.methodRef}`)
  }
}

export function isMethodGoneError(error: unknown): error is MethodGoneError {
  return (error as { code?: unknown } | null | undefined)?.code === 'METHOD_GONE'
}

/**
 * PayPal doesn't let your account save payment methods. Apply in your business account under Account Settings > Payment Preferences >
 * Save PayPal and Venmo payment methods, and turn on Vault for your app in the developer dashboard. PayPal's support asks for `debugId`.
 */
export class SavingNotAllowedError extends Error {
  override readonly name = 'SavingNotAllowedError'
  readonly code = 'SAVING_NOT_ALLOWED' as const
  readonly httpStatus = 503 as const

  constructor(readonly context: { issues: string[]; debugId?: string }) {
    super(`PayPal does not let this account use saved payment methods: ${context.issues.join(', ')}`)
  }
}

export function isSavingNotAllowedError(error: unknown): error is SavingNotAllowedError {
  return (error as { code?: unknown } | null | undefined)?.code === 'SAVING_NOT_ALLOWED'
}

/** What a provider can do. `state` is what it needs from its own reading. */
export type SavedCalls<State extends { methodRef: string }> = Omit<SavedProvider, 'checkCharge' | 'charge' | 'removeMethod'> & {
  read(ref: SavedChargeRef): Promise<{ charge: SavedCharge; state: State }>
  take(ref: SavedChargeRef, state: State): Promise<SavedCharge>
  /** Null when no customer has it. */
  findMethod(methodRef: string): Promise<SavedMethod | null>
  remove(methodRef: string): Promise<void>
}

/** The rules that are the same for every provider. */
export function savedProvider<State extends { methodRef: string }>({ read, take, findMethod, remove, ...calls }: SavedCalls<State>): SavedProvider {
  const belongs = async ({ customerRef, methodRef }: SavedMethodRef) => (await findMethod(methodRef))?.customerRef === customerRef
  return {
    ...calls,
    async startCharge(request) {
      plainAmount(request.amount, 'a charge')
      if (!await belongs(request)) throw new MethodGoneError({ methodRef: request.methodRef })
      return calls.startCharge(request)
    },
    checkCharge: async (ref) => (await read(ref)).charge,
    async charge(ref) {
      const { charge, state } = await read(ref)
      if (charge.kind !== 'started') return charge
      return take(ref, state).catch(async (error: unknown) => {
        // Another call may have been faster, or an answer got lost. So after an error, see what happened.
        const { charge: now } = await read(ref).catch(() => { throw error })
        if (now.kind !== 'started') return now
        throw await findMethod(state.methodRef).catch(() => error) ? error : new MethodGoneError({ methodRef: state.methodRef })
      })
    },
    async removeMethod(method) {
      if (await belongs(method)) await remove(method.methodRef)
    },
  }
}

/** Compares what the provider has with what was asked for. */
export function assertSameCharge(ref: Omit<SavedChargeRef, 'providerRef'>, amount: number | bigint, currency: string): void {
  const [asked, found] = [money(ref.amount, ref.currency), money(amount, currency)]
  if (asked !== found) throw new SavedConflictError({ key: ref.chargeKey, asked, found })
}

export type SettleSavedChargeDeps<S extends Schema = Schema> = LedgerDbBag<S> & { saved: SavedProvider; intentStore: IntentStore }

/**
 * Charges a saved payment method and books the payment, in one call. Your intent store keeps the charge between the steps, so call it
 * again after a crash, for a webhook event and as long as it's `pending`: the money is taken once and booked once. `settled` means
 * that an earlier call booked it.
 */
export async function settleSavedCharge<S extends Schema>(
  request: SavedChargeRequest,
  { saved, ledger, db, intentStore }: SettleSavedChargeDeps<S>,
): Promise<SavedCharge | { kind: 'settled' }> {
  const { chargeKey, amount, currency } = request
  const claim = await intentStore.claimIntent(chargeKey, { amount: plainAmount(amount, 'a charge'), currency })
  // The store says what was charged under this key. Another amount or currency is another charge.
  const same = (found: { amount: number | bigint | string; currency: string }) => assertSameCharge({ chargeKey, amount, currency }, BigInt(found.amount), found.currency)
  if (claim !== 'won' && claim !== 'pending') {
    if (claim !== 'settled') same(claim)
    return { kind: 'settled' }
  }
  let providerRef: string | undefined
  if (claim === 'pending') {
    const open = (await intentStore.listUnsettledIntents(0)).find((intent) => intent.chargeKey === chargeKey)
    // Another call has settled it at this moment.
    if (!open) throw new ChargeIntentPendingError(chargeKey)
    same(open)
    providerRef = open.providerRef
  }
  if (!providerRef) {
    ;({ providerRef } = await saved.startCharge(request))
    // Only a charge that is in the store takes money.
    await intentStore.recordProviderRef(chargeKey, providerRef)
  }
  const charge = await saved.charge({ chargeKey, providerRef, amount, currency })
  if (charge.kind === 'captured') {
    await confirmSettlement(chargeKey, { amount: Number(charge.amount), currency: charge.currency, providerRef: charge.captureRef }, { ledger, db })
    await intentStore.markIntentSettled(chargeKey)
  }
  return charge
}
