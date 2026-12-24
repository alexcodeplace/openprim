import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { PreparePurchaseInput, PurchaseView } from '@openprim/commerce-marketplace/purchase'
import { useErrorOnScreen } from '@openprim/util/react'
import { stopped } from '../calls.js'
import type { PurchaseBindingState, PurchaseBrowserResponse, PurchaseProviderProps } from './types.js'
import { PurchaseBindingError, safeError, invalid } from './errors.js'
import { revivePurchaseResponse } from './revive.js'
import { inputIdentity, prepareInput } from './input.js'
import * as v from './value.js'

const Context = createContext<PurchaseBindingState | null>(null)
interface Display { response: PurchaseBrowserResponse | null; pending: boolean; needsReload: boolean; error: PurchaseBindingError | null }
type Operation = 'prepare' | 'commit' | 'read' | 'cancel'
function terminal(value: PurchaseView | undefined): boolean { return value?.state === 'paid' || value?.state === 'cancelled' }
function originalIdentity(value: PurchaseView): string {
  const order = value.order
  const lineOrder = <T extends readonly [string, ...unknown[]]>(rows: T[]): T[] => rows.sort((a, b) => a[0].localeCompare(b[0]))
  return JSON.stringify({
    priceMode: order.priceMode, subtotal: order.subtotal, shipping: order.shipping, tax: order.tax, discount: order.discount,
    lines: lineOrder(value.lines.map(line => [line.orderLineId, line.variantId, line.productId, line.vendorId,
      line.title, line.sku, line.quantity, line.unitAmountMinor, line.priceMode] as const)),
    orderLines: lineOrder(order.lines.map(line => [line.id, line.orderId, line.variantId, line.kind,
      line.qty, line.unitPrice, line.lineTotal, line.vendorId] as const)),
  }, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
}
function shipmentIdentity(value: PurchaseView): string {
  return JSON.stringify(value.shipments.map(item => [item.shipmentId, item.vendorId, item.serviceId, item.method])
    .sort((a, b) => a[0]!.localeCompare(b[0]!)))
}
function checkedResponse(value: unknown, buyer: string, previous?: PurchaseView, expectedId?: string): PurchaseBrowserResponse {
  const result = revivePurchaseResponse(value), next = result.purchase
  if (next.buyerUserId !== buyer || (expectedId !== undefined && next.id !== expectedId)) invalid()
  if (previous && (next.id !== previous.id || next.orderId !== previous.orderId || next.buyerUserId !== previous.buyerUserId
    || next.currency !== previous.currency || next.totalMinor !== previous.totalMinor || next.creditMinor !== previous.creditMinor
    || next.externalMinor !== previous.externalMinor || next.market !== previous.market || next.marketVersion !== previous.marketVersion
    || next.createdAt.getTime() !== previous.createdAt.getTime() || next.expiresAt.getTime() !== previous.expiresAt.getTime()
    || originalIdentity(next) !== originalIdentity(previous)
    || (previous.shipments.length > 0 && shipmentIdentity(next) !== shipmentIdentity(previous))
    || ((previous.state === 'committed' || previous.state === 'unknown') && next.state === 'ready')
    || (previous.order.status === 'refunded' && next.order.status !== 'refunded')
    || (previous.order.status === 'partially_refunded' && !['partially_refunded', 'refunded'].includes(next.order.status))
    || (terminal(previous) && next.state !== previous.state)
    || (previous.paidAt !== null && next.paidAt?.getTime() !== previous.paidAt.getTime())
    || (previous.providerRef !== null && next.providerRef !== previous.providerRef))) invalid()
  return result
}
function Session(props: PurchaseProviderProps): ReactElement {
  const { client, buyerUserId, children } = props
  if (!client || ['prepare', 'commit', 'read', 'cancel'].some(key => typeof client[key as keyof typeof client] !== 'function')) invalid()
  const [display, setDisplay] = useState<Display>(() => ({ response: props.initialData == null ? null
    : checkedResponse(props.initialData, buyerUserId), pending: false, needsReload: false, error: null }))
  const displayRef = useRef(display); displayRef.current = display
  const onScreen = useErrorOnScreen()
  const mounted = useRef(true), generation = useRef(0), running = useRef(false), intent = useRef<string | null>(null)
  const transport = useRef(client), settledClient = useRef(client)
  if (transport.current !== client) { transport.current = client; generation.current++; running.current = false }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++ } }, [])
  useEffect(() => {
    if (settledClient.current === client) return
    settledClient.current = client
    const current = displayRef.current
    const next = { ...current, pending: false, needsReload: current.needsReload || current.response !== null,
      response: current.response === null ? null : { ...current.response, paymentAction: null }, error: null }
    displayRef.current = next; setDisplay(next)
  }, [client])
  /** `prepare` checks if the step is possible, and gives back what asks the server. What goes wrong is in `error`, and thrown. */
  const run = useCallback((operation: Operation, prepare: () => { ask(): Promise<unknown>; expectedId?: string; replace?: boolean }): Promise<PurchaseView> => onScreen.run(async () => {
    if (!mounted.current || transport.current !== client) throw stopped()
    let step: ReturnType<typeof prepare>
    try {
      if (running.current) throw new PurchaseBindingError('PURCHASE_BINDING_BUSY')
      step = prepare()
    } catch (reason) {
      const error = safeError(reason)
      const next = { ...displayRef.current, error }
      displayRef.current = next; setDisplay(next)
      throw error
    }
    running.current = true
    const epoch = ++generation.current, previous = displayRef.current.response?.purchase
    const active = () => mounted.current && generation.current === epoch && transport.current === client
    const show = (next: Display) => { displayRef.current = next; setDisplay(next) }
    show({ ...displayRef.current, pending: true, error: null })
    try {
      const response = checkedResponse(await step.ask(), buyerUserId, step.replace ? undefined : previous, step.expectedId)
      if (!active()) throw stopped()
      show({ response, pending: false, needsReload: false, error: null })
      return revivePurchaseResponse(response).purchase
    } catch (reason) {
      if (!active()) throw stopped()
      const error = safeError(reason), before = displayRef.current
      show({ pending: false, needsReload: before.needsReload || operation === 'commit' || operation === 'cancel' || previous !== undefined, error,
        response: before.response === null ? null : { ...before.response, paymentAction: null } })
      throw error
    } finally { if (active()) running.current = false }
  }, error => displayRef.current.error === error), [client, buyerUserId, onScreen])
  const prepare = useCallback((value: PreparePurchaseInput) => run('prepare', () => {
    const request = prepareInput(value), key = inputIdentity(request), previous = displayRef.current.response?.purchase
    if (settledClient.current !== client || displayRef.current.needsReload || (!terminal(previous) && ((intent.current !== null && intent.current !== key)
      || (previous !== undefined && intent.current === null)))) throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE')
    const replace = terminal(previous) && intent.current !== key
    intent.current = key
    return { ask: () => client.prepare(request), replace }
  }), [client, run])
  const mutate = useCallback((operation: 'commit' | 'cancel') => run(operation, () => {
    const value = displayRef.current, source = value.response?.purchase
    if (settledClient.current !== client || !source || source.state !== 'ready' || value.needsReload) throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE')
    return { ask: () => client[operation](source.id), expectedId: source.id }
  }), [client, run])
  const commit = useCallback(() => mutate('commit'), [mutate])
  const cancel = useCallback(() => mutate('cancel'), [mutate])
  const reload = useCallback((idValue?: string) => run('read', () => {
    const previous = displayRef.current.response?.purchase, id = v.uuid(idValue ?? previous?.id)
    if (previous && previous.id !== id) throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE')
    return { ask: () => client.read(id), expectedId: id }
  }), [client, run])
  const value = useMemo<PurchaseBindingState>(() => {
    const copied = display.response === null ? null : revivePurchaseResponse(display.response)
    const unsettled = settledClient.current !== client
    const needsReload = display.needsReload || (unsettled && copied !== null)
    const available = copied?.purchase.state === 'ready' && !display.pending && !needsReload && !unsettled
    return { purchase: copied?.purchase ?? null, paymentAction: unsettled ? null : copied?.paymentAction ?? null,
      pending: display.pending, needsReload, get error() { return onScreen.use(display.error) },
      canCommit: available, canCancel: available, prepare, commit, reload, cancel }
  }, [display, client, prepare, commit, reload, cancel, onScreen])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
/** A new authenticated display scope gets a new state instance, never the previous buyer's cached response. */
export function PurchaseProvider(props: PurchaseProviderProps): ReactElement {
  const buyerUserId = v.uuid(props.buyerUserId), scopeKey = v.text(props.scopeKey, 256)
  return <Session key={JSON.stringify([buyerUserId, scopeKey])} {...props} buyerUserId={buyerUserId} />
}
export function usePurchase(): PurchaseBindingState {
  const value = useContext(Context)
  if (!value) throw new PurchaseBindingError('PURCHASE_BINDING_PROVIDER_MISSING')
  return value
}
