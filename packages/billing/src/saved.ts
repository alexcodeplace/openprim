import type { Schema } from '@openprim/db'
import { ChargeIntentPendingError } from './errors.js'
import { money, plainAmount } from './holds.js'
import {
  type ChargeRequest, confirmSettlement, type IntentStore, type LedgerDbBag, type OpenIntent, type ProviderEvent, type SettledIntent,
} from './index.js'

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

/** Which charge you mean. Save `providerRef` when you start it. When you pass `methodRef` too, `charge` takes nothing from another method. */
export type SavedChargeRef = { chargeKey: string; providerRef: string; amount: bigint; currency: string; methodRef?: string | undefined }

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
  /** Nothing was taken. `code` is the provider's reason, or `closed` for a charge that you closed. Use a new `chargeKey` for the next try. */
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

/** `approved` when the buyer has just agreed to this charge, maybe with another method. */
type SavedState = { methodRef: string; approved?: boolean }

/** What a provider can do. `state` is what it needs from its own reading, and `method` is what `findMethod` found. */
export type SavedCalls<State extends SavedState, Method extends SavedMethod = SavedMethod> = Omit<SavedProvider, 'startCharge' | 'checkCharge' | 'charge' | 'removeMethod'> & {
  startCharge(request: SavedChargeRequest, method: Method): Promise<{ providerRef: string }>
  read(ref: SavedChargeRef): Promise<{ charge: SavedCharge; state: State }>
  take(ref: SavedChargeRef, state: State): Promise<SavedCharge>
  /** Null when no customer has it. */
  findMethod(methodRef: string): Promise<Method | null>
  remove(methodRef: string): Promise<void>
}

/** The rules that are the same for every provider. */
export function savedProvider<State extends SavedState, Method extends SavedMethod = SavedMethod>(
  { startCharge, read, take, findMethod, remove, ...calls }: SavedCalls<State, Method>,
): SavedProvider {
  /** Null also when it belongs to somebody else. */
  const ownMethod = async ({ customerRef, methodRef }: SavedMethodRef) => {
    const found = await findMethod(methodRef)
    return found !== null && found.customerRef === customerRef ? found : null
  }
  return {
    ...calls,
    async startCharge(request) {
      plainAmount(request.amount, 'a charge')
      const method = await ownMethod(request)
      if (!method) throw new MethodGoneError({ methodRef: request.methodRef })
      return startCharge(request, method)
    },
    checkCharge: async (ref) => (await read(ref)).charge,
    async charge(ref) {
      const { charge, state } = await read(ref)
      if (charge.kind !== 'started') return charge
      if (!state.approved && ref.methodRef !== undefined && ref.methodRef !== state.methodRef) {
        throw new SavedConflictError({ key: ref.chargeKey, asked: ref.methodRef, found: state.methodRef })
      }
      return take(ref, state).catch(async (error: unknown) => {
        // Another call may have been faster, or an answer got lost. So after an error, see what happened.
        const { charge: now } = await read(ref).catch(() => { throw error })
        if (now.kind !== 'started') return now
        throw await findMethod(state.methodRef).catch(() => error) ? error : new MethodGoneError({ methodRef: state.methodRef })
      })
    },
    async removeMethod(method) {
      if (!await ownMethod(method)) return
      await remove(method.methodRef).catch(async (error: unknown) => {
        // Another call may have been faster, or the answer got lost.
        if (await ownMethod(method)) throw error
      })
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
 * that an earlier call booked it. For a charge that you closed it takes nothing, but books what a buyer has paid since.
 */
export async function settleSavedCharge<S extends Schema>(
  request: SavedChargeRequest,
  { saved, ledger, db, intentStore, onProblem }: SettleSavedChargeDeps<S>,
): Promise<SavedCharge | { kind: 'settled' }> {
  const { chargeKey, amount, currency, methodRef } = request
  const asked = { amount: plainAmount(amount, 'a charge'), currency }
  const look = async (): Promise<'won' | 'settled' | SettledIntent | OpenIntent> => {
    const claim = await intentStore.claimIntent(chargeKey, asked)
    if (claim !== 'pending' && !(typeof claim === 'object' && claim.status === 'pending' && claim.providerRef === undefined)) return claim
    // This store doesn't tell more than that, so the rest is in its list.
    const open = (await intentStore.listUnsettledIntents(0)).find((intent) => intent.chargeKey === chargeKey)
    // Another call has settled it at this moment, or somebody closed it.
    if (!open) throw new ChargeIntentPendingError(chargeKey)
    return { ...open, status: 'pending' }
  }
  // The store says what was charged under this key. Another amount or currency is another charge.
  const same = (found: SettledIntent | OpenIntent) => assertSameCharge({ chargeKey, amount, currency }, BigInt(found.amount), found.currency)

  let found = await look()
  let started: string | undefined
  if (found === 'won' || (typeof found === 'object' && found.status === 'pending' && !found.providerRef)) {
    if (found !== 'won') same(found)
    started = (await saved.startCharge(request)).providerRef
    // Only a charge that is in the store takes money. Another call may have saved one first, so ask which one it is.
    await intentStore.recordProviderRef(chargeKey, started)
    found = await look()
  }
  if (found === 'settled') return { kind: 'settled' }
  if (found !== 'won') same(found)
  if (found !== 'won' && found.status === 'settled') return { kind: 'settled' }

  const closed = found !== 'won' && found.status === 'failed'
  const providerRef = (found === 'won' ? undefined : found.providerRef) ?? started
  if (!providerRef) return { kind: 'declined', code: 'closed' }
  const ref = { chargeKey, providerRef, amount, currency, methodRef }
  const charge = await (closed ? saved.checkCharge(ref) : saved.charge(ref))
  if (closed && (charge.kind === 'started' || charge.kind === 'waiting')) return { kind: 'declined', code: 'closed' }
  if (charge.kind === 'captured') {
    await confirmSettlement(chargeKey, { amount: Number(charge.amount), currency: charge.currency, providerRef: charge.captureRef }, { ledger, db, onProblem })
    await intentStore.markIntentSettled(chargeKey)
  }
  return charge
}
