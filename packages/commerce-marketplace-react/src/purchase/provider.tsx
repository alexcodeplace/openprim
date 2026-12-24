import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { PreparePurchaseInput, PurchaseView } from '@openprim/commerce-marketplace/purchase'
import type { PurchaseBindingState, PurchaseBrowserResponse, PurchaseProviderProps } from './types.js'
import { PurchaseBindingError, safeError, invalid } from './errors.js'
import { revivePurchaseResponse } from './revive.js'
import { inputIdentity, prepareInput } from './input.js'
import * as v from './value.js'

const Context = createContext<PurchaseBindingState | null>(null)
interface Display { response: PurchaseBrowserResponse | null; busy: boolean; needsRefresh: boolean; error: PurchaseBindingError | null }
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
  const [display, setDisplay] = useState<Display>(() => ({ response: props.initialResponse == null ? null
    : checkedResponse(props.initialResponse, buyerUserId), busy: false, needsRefresh: false, error: null }))
  const displayRef = useRef(display); displayRef.current = display
  const mounted = useRef(true), generation = useRef(0), running = useRef(false), intent = useRef<string | null>(null)
  const transport = useRef(client), settledClient = useRef(client)
  if (transport.current !== client) { transport.current = client; generation.current++; running.current = false }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++ } }, [])
  useEffect(() => {
    if (settledClient.current === client) return
    settledClient.current = client
    const current = displayRef.current
    const next = { ...current, busy: false, needsRefresh: current.needsRefresh || current.response !== null,
      response: current.response === null ? null : { ...current.response, paymentAction: null }, error: null }
    displayRef.current = next; setDisplay(next)
  }, [client])
  const failure = useCallback((error: unknown): null => {
    if (mounted.current) setDisplay(current => ({ ...current, error: safeError(error) }))
    return null
  }, [])
  const execute = useCallback(async (operation: Operation, call: () => Promise<unknown>, expectedId?: string, replace = false): Promise<PurchaseView | null> => {
    if (!mounted.current || transport.current !== client) return null
    if (running.current) return failure(new PurchaseBindingError('PURCHASE_BINDING_BUSY'))
    running.current = true
    const epoch = ++generation.current, previous = displayRef.current.response?.purchase
    const current = () => mounted.current && generation.current === epoch && transport.current === client
    const started = { ...displayRef.current, busy: true, error: null }
    displayRef.current = started; setDisplay(started)
    try {
      const raw = await call()
      if (!current()) return null
      const result = checkedResponse(raw, buyerUserId, replace ? undefined : previous, expectedId)
      setDisplay({ response: result, busy: false, needsRefresh: false, error: null })
      displayRef.current = { response: result, busy: false, needsRefresh: false, error: null }
      return revivePurchaseResponse(result).purchase
    } catch (error) {
      if (!current()) return null
      const needsRefresh = displayRef.current.needsRefresh || operation === 'commit' || operation === 'cancel' || previous !== undefined
      const value: Display = { ...displayRef.current, busy: false, needsRefresh, error: safeError(error),
        response: displayRef.current.response === null ? null : { ...displayRef.current.response, paymentAction: null } }
      displayRef.current = value; setDisplay(value)
      return null
    } finally { if (current()) running.current = false }
  }, [client, buyerUserId, failure])
  const prepare = useCallback(async (value: PreparePurchaseInput): Promise<PurchaseView | null> => {
    if (!mounted.current || transport.current !== client) return null
    try {
      if (running.current) return failure(new PurchaseBindingError('PURCHASE_BINDING_BUSY'))
      const request = prepareInput(value), key = inputIdentity(request), previous = displayRef.current.response?.purchase
      if (settledClient.current !== client || displayRef.current.needsRefresh || (!terminal(previous) && ((intent.current !== null && intent.current !== key)
        || (previous !== undefined && intent.current === null)))) return failure(new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE'))
      const replace = terminal(previous) && intent.current !== key
      intent.current = key
      return execute('prepare', () => client.prepare(request), undefined, replace)
    } catch (error) { return failure(error) }
  }, [client, execute, failure])
  const mutate = useCallback(async (operation: 'commit' | 'cancel'): Promise<PurchaseView | null> => {
    if (!mounted.current || transport.current !== client) return null
    const value = displayRef.current, source = value.response?.purchase
    if (settledClient.current !== client || !source || source.state !== 'ready' || value.needsRefresh) return failure(new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE'))
    return execute(operation, () => client[operation](source.id), source.id)
  }, [client, execute, failure])
  const commit = useCallback(() => mutate('commit'), [mutate])
  const cancel = useCallback(() => mutate('cancel'), [mutate])
  const refresh = useCallback(async (idValue?: string): Promise<PurchaseView | null> => {
    if (!mounted.current || transport.current !== client) return null
    try {
      const previous = displayRef.current.response?.purchase, id = v.uuid(idValue ?? previous?.id)
      if (previous && previous.id !== id) return failure(new PurchaseBindingError('PURCHASE_BINDING_INVALID_STATE'))
      return execute('read', () => client.read(id), id)
    } catch (error) { return failure(error) }
  }, [client, execute, failure])
  const value = useMemo<PurchaseBindingState>(() => {
    const copied = display.response === null ? null : revivePurchaseResponse(display.response)
    const unsettled = settledClient.current !== client
    const needsRefresh = display.needsRefresh || (unsettled && copied !== null)
    const available = copied?.purchase.state === 'ready' && !display.busy && !needsRefresh && !unsettled
    return { purchase: copied?.purchase ?? null, paymentAction: unsettled ? null : copied?.paymentAction ?? null,
      busy: display.busy, needsRefresh, error: display.error,
      canCommit: available, canCancel: available, prepare, commit, refresh, cancel }
  }, [display, client, prepare, commit, refresh, cancel])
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
