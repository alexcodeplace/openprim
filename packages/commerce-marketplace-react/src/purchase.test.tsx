import { StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PreparePurchaseInput, PurchaseView } from '@openprim/commerce-marketplace/purchase'
import { PurchaseProvider, usePurchase, revivePurchaseView, revivePurchaseResponse,
  PurchaseBindingError, isPurchaseBindingError, type PurchaseBrowserClient, type PurchaseBrowserResponse } from './purchase.js'

const BUYER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PURCHASE = '11111111-1111-4111-8111-111111111111', ORDER = '22222222-2222-4222-8222-222222222222'
const VARIANT = '33333333-3333-4333-8333-333333333333', PRODUCT = '44444444-4444-4444-8444-444444444444'
const VENDOR = '55555555-5555-4555-8555-555555555555', LINE = '66666666-6666-4666-8666-666666666666'
const SPLIT = '77777777-7777-4777-8777-777777777777', SHIPMENT = '88888888-8888-4888-8888-888888888888'
function purchase(state: PurchaseView['state'] = 'ready', buyerUserId = BUYER): PurchaseView {
  return { id: PURCHASE, orderId: ORDER, market: 'independent', marketVersion: 'v1', buyerUserId, state,
    currency: 'EUR', totalMinor: 1100n, creditMinor: 300n, externalMinor: 800n,
    createdAt: new Date('2026-09-24T10:00:00.000Z'), expiresAt: new Date('2026-09-24T10:15:00.000Z'),
    paidAt: state === 'paid' ? new Date('2026-09-24T10:01:00.000Z') : null, providerRef: state === 'paid' ? 'actual-provider-reference' : null,
    lines: [{ variantId: VARIANT, productId: PRODUCT, vendorId: VENDOR, title: 'Original product', sku: 'SKU-1', quantity: 1,
      unitAmountMinor: 1000n, priceMode: 'exclusive', orderLineId: LINE }],
    shipments: state === 'paid' ? [{ vendorId: VENDOR, shipmentId: SHIPMENT, serviceId: 'standard', method: 'delivery' }] : [],
    order: { id: ORDER, buyerRef: { userId: buyerUserId }, status: state === 'ready' ? 'pending' : state === 'paid' ? 'paid' : state === 'cancelled' ? 'failed' : 'charging',
      currency: 'EUR', priceMode: 'exclusive', subtotal: 1000n, shipping: 0n, tax: 100n, discount: 0n, total: 1100n,
      lines: [{ id: LINE, orderId: ORDER, variantId: VARIANT, kind: 'physical', qty: 1, unitPrice: 1000n, lineTotal: 1000n, vendorId: VENDOR }],
      splits: [{ id: SPLIT, orderId: ORDER, vendorId: null, amount: 1100n, funder: 'platform' }], fulfillmentState: { steps: {} } },
  }
}
function response(state: PurchaseView['state'] = 'ready', buyerUserId = BUYER): PurchaseBrowserResponse { return { purchase: purchase(state, buyerUserId), paymentAction: null } }
function input(): PreparePurchaseInput {
  return { operationId: 'original-operation', market: 'independent', lines: [{ variantId: VARIANT, quantity: 1 }], destinationCountry: 'DE',
    address: { name: 'Buyer', line1: 'Original address', city: 'City', postalCode: '', country: 'DE' },
    deliveries: [{ vendorId: VENDOR, serviceId: 'standard' }], promotion: null, credit: null }
}
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item))
function client(): PurchaseBrowserClient {
  return { prepare: vi.fn().mockResolvedValue(wire(response())), commit: vi.fn().mockResolvedValue(wire(response('paid'))),
    read: vi.fn().mockResolvedValue(wire(response('paid'))), cancel: vi.fn().mockResolvedValue(wire(response('cancelled'))) }
}
function wrapper(api: PurchaseBrowserClient, initial?: PurchaseBrowserResponse | null) {
  return ({ children }: { children: ReactNode }) => <StrictMode><PurchaseProvider client={api} buyerUserId={BUYER}
    scopeKey="actual-session" initialData={initial}>{children}</PurchaseProvider></StrictMode>
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function Probe() {
  const state = usePurchase()
  return <section aria-busy={state.pending}>
    <p role="status">{state.purchase?.state ?? 'empty'}</p>
    <button disabled={!state.canCommit} onClick={() => void state.commit()}>Pay original purchase</button>
    <button disabled={!state.canCancel} onClick={() => void state.cancel()}>Cancel original purchase</button>
    <button disabled={state.pending} onClick={() => void state.reload()}>Check status</button>
    {state.error && <p role="alert">{state.error.code}</p>}
  </section>
}

describe('purchase wire boundary', () => {
  it('revives native and JSON amounts/dates while copying original nested records', () => {
    const original = purchase('paid'), raw = wire(original)
    const revived = revivePurchaseView(raw)
    expect(revived).toEqual(original)
    expect(revivePurchaseResponse(wire({ purchase: original, paymentAction: null }))).toEqual({ purchase: original, paymentAction: null })
    const copied = revivePurchaseView(original)
    copied.lines[0]!.title = 'Changed copy'; copied.createdAt.setUTCFullYear(2000)
    expect(original.lines[0]?.title).toBe('Original product')
    expect(original.createdAt.getUTCFullYear()).toBe(2026)
  })

  it('preserves integer money above the safe-number range using decimal strings', () => {
    const original = purchase(), amount = 9007199254740993n
    original.totalMinor = amount; original.creditMinor = amount; original.externalMinor = 0n
    original.order.total = amount; original.order.subtotal = amount; original.order.tax = 0n
    original.order.lines[0]!.unitPrice = amount; original.order.lines[0]!.lineTotal = amount
    original.order.splits[0]!.amount = amount; original.lines[0]!.unitAmountMinor = amount
    expect(revivePurchaseView(wire(original)).totalMinor).toBe(amount)
    expect(() => revivePurchaseView({ ...original, totalMinor: Number(amount) })).toThrow(PurchaseBindingError)
  })

  it('rejects malformed source, sparse records, wrong parties and missing money without echoing payloads', () => {
    const base = purchase()
    for (const candidate of [null, { ...base, totalMinor: undefined }, { ...base, totalMinor: -1n }, { ...base, createdAt: new Date(NaN) },
      { ...base, state: 'something-else' }, { ...base, lines: new Array(1) }, { ...base, lines: [] },
      { ...base, buyerUserId: OTHER }, { ...base, totalMinor: 1n }, { ...base, order: { ...base.order, id: PURCHASE } },
      { ...base, order: { ...base.order, lines: new Array(1) } }, JSON.parse('{"__proto__":{"private":"secret"}}')]) {
      try { revivePurchaseView(candidate); throw new Error('unexpected acceptance') }
      catch (error) { expect(isPurchaseBindingError(error)).toBe(true); expect((error as Error).message).not.toContain('secret') }
    }
  })

  it('validates explicit provider actions and never accepts unsafe navigation or action on terminal sources', () => {
    const current = purchase('committed')
    expect(revivePurchaseResponse({ purchase: current, paymentAction: { kind: 'redirect', url: 'https://payments.example/continue' } }).paymentAction)
      .toEqual({ kind: 'redirect', url: 'https://payments.example/continue' })
    expect(revivePurchaseResponse({ purchase: current, paymentAction: { kind: 'client_secret', provider: 'chosen-provider', clientSecret: 'browser-only-token' } }).paymentAction?.kind).toBe('client_secret')
    for (const url of ['javascript:alert(1)', '//payments.example', 'http://payments.example', 'https://user:password@payments.example']) {
      expect(() => revivePurchaseResponse({ purchase: current, paymentAction: { kind: 'redirect', url } })).toThrow(PurchaseBindingError)
    }
    expect(() => revivePurchaseResponse({ purchase: purchase('paid'), paymentAction: { kind: 'client_secret', provider: 'chosen-provider', clientSecret: 'token' } })).toThrow(PurchaseBindingError)
  })

  it('accepts a real same-origin payment continuation without relaxing absolute HTTPS or purchase authority', () => {
    const current = purchase('committed')
    expect(revivePurchaseResponse({ purchase: current, paymentAction: { kind: 'redirect', url: '/demo/pay/original?mode=confirm' } }).paymentAction)
      .toEqual({ kind: 'redirect', url: '/demo/pay/original?mode=confirm' })
    for (const url of ['//elsewhere.example/pay', '/%2f%2fevil.example', '/a/..//evil.example', '/%5cevil.example', '/%0aSecret', '/%ZZ', 'http://127.0.0.1/pay']) {
      expect(() => revivePurchaseResponse({ purchase: current, paymentAction: { kind: 'redirect', url } })).toThrow(PurchaseBindingError)
    }
    for (const state of ['ready', 'paid', 'cancelled'] as const) {
      expect(() => revivePurchaseResponse({ purchase: purchase(state), paymentAction: { kind: 'redirect', url: '/pay/original' } })).toThrow(PurchaseBindingError)
    }
  })

  it('uses a structural public error contract, not package instance identity', () => {
    const error = new PurchaseBindingError('PURCHASE_BINDING_INVALID_WIRE')
    expect(isPurchaseBindingError(error)).toBe(true)
    expect(isPurchaseBindingError({ name: error.name, code: error.code, message: error.message })).toBe(true)
    expect(isPurchaseBindingError({ name: error.name, code: 'OTHER', message: '' })).toBe(false)
  })
})

describe('purchase wire copy budget', () => {
  it('rejects oversized multi-byte payloads before dropping unknown fields', () => {
    const source = response().purchase
    expect(() => revivePurchaseView({ ...source, extra: Array.from({ length: 3 }, () => '€'.repeat(32768)) })).toThrow(PurchaseBindingError)
    expect(revivePurchaseView({ ...source, extra: '€'.repeat(100) }).id).toBe(source.id)
  })
})

describe('headless purchase provider', () => {
  it('requires its provider and renders an exact SSR seed without fetching even under StrictMode', () => {
    expect(() => renderHook(() => usePurchase())).toThrow(PurchaseBindingError)
    const api = client(), seed = response()
    const html = renderToString(<PurchaseProvider client={api} buyerUserId={BUYER} scopeKey="session" initialData={seed}><Probe /></PurchaseProvider>)
    expect(html).toContain('ready'); expect(html).not.toContain('actual-provider-reference')
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, seed) })
    expect(result.current.purchase).toEqual(seed.purchase)
    expect(result.current.canCommit).toBe(true)
    expect(api.read).not.toHaveBeenCalled(); expect(api.prepare).not.toHaveBeenCalled()
  })

  it('starts empty with an explicit null seed and loads only by a requested owned ID', async () => {
    const api = client(), { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, null) })
    expect(result.current.purchase).toBeNull()
    expect(api.read).not.toHaveBeenCalled()
    await act(async () => { await result.current.reload(PURCHASE) })
    expect(api.read).toHaveBeenCalledWith(PURCHASE)
    expect(result.current.purchase?.state).toBe('paid')
    expect(api.prepare).not.toHaveBeenCalled(); expect(api.commit).not.toHaveBeenCalled()
  })

  it('suppresses duplicate submissions and preserves the original operation input during await', async () => {
    const api = client(), pending = deferred<unknown>(), request = input(), before = structuredClone(request)
    api.prepare = vi.fn(() => pending.promise)
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api) })
    let first!: Promise<PurchaseView>
    act(() => { first = result.current.prepare(request) })
    request.lines[0]!.quantity = 9; request.address!.line1 = 'Mutated'
    await act(async () => { await expect(result.current.prepare(input())).rejects.toMatchObject({ code: 'PURCHASE_BINDING_BUSY' }) })
    expect(api.prepare).toHaveBeenCalledTimes(1)
    expect(api.prepare).toHaveBeenCalledWith(before)
    await act(async () => { pending.resolve(wire(response())); await first })
    expect(result.current.purchase?.state).toBe('ready')
  })

  it('retains the original prepare key on uncertain retry and refuses replacing an active source', async () => {
    const api = client()
    api.prepare = vi.fn().mockRejectedValueOnce(new Error('private transport token')).mockResolvedValueOnce(wire(response()))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api) })
    await act(async () => { await expect(result.current.prepare(input())).rejects.toMatchObject({ code: 'PURCHASE_BINDING_TRANSPORT' }) })
    expect(result.current.error?.code).toBe('PURCHASE_BINDING_TRANSPORT')
    expect(result.current.error?.message).not.toContain('private transport token')
    await act(async () => { await result.current.prepare(input()) })
    expect(vi.mocked(api.prepare).mock.calls.map(call => call[0].operationId)).toEqual(['original-operation', 'original-operation'])
    await act(async () => { await expect(result.current.prepare({ ...input(), operationId: 'different' })).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_STATE' }) })
    expect(api.prepare).toHaveBeenCalledTimes(2)
    expect(result.current.purchase?.id).toBe(PURCHASE)
  })

  it('turns a commit transport error into required read recovery, not another payment or ready cancellation', async () => {
    const api = client(); api.commit = vi.fn().mockRejectedValue(new Error('private provider payload'))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, response()) })
    await act(async () => { await expect(result.current.commit()).rejects.toThrow("That didn't work. Please check how it stands before you try again.") })
    expect(result.current.needsReload).toBe(true)
    expect(result.current.canCommit).toBe(false); expect(result.current.canCancel).toBe(false)
    await act(async () => {
      await expect(result.current.commit()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_STATE' })
      await expect(result.current.cancel()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_STATE' })
    })
    expect(api.commit).toHaveBeenCalledTimes(1); expect(api.cancel).not.toHaveBeenCalled()
    await act(async () => { await result.current.reload() })
    expect(result.current.purchase?.state).toBe('paid')
    expect(result.current.needsReload).toBe(false)
    expect(api.read).toHaveBeenCalledTimes(1); expect(api.commit).toHaveBeenCalledTimes(1)
  })

  it('does not infer paid state from browser SDK success or an unknown server status', async () => {
    const api = client(); api.commit = vi.fn().mockResolvedValue({ ...response('committed'), paymentAction: { kind: 'client_secret', provider: 'chosen', clientSecret: 'ephemeral-token' } })
    api.read = vi.fn().mockResolvedValue(wire(response('unknown')))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, response()) })
    await act(async () => { await result.current.commit() })
    expect(result.current.paymentAction?.kind).toBe('client_secret')
    await act(async () => { await result.current.reload() })
    expect(result.current.purchase?.state).toBe('unknown'); expect(result.current.paymentAction).toBeNull()
    expect(result.current.canCommit).toBe(false); expect(result.current.canCancel).toBe(false)
    expect(sessionStorage.getItem('ephemeral-token')).toBeNull()
  })

  it('rejects a changed response source and terminal downgrade without replacing the confirmed purchase', async () => {
    const api = client(); api.read = vi.fn().mockResolvedValue(wire(response()))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, response('paid')) })
    await act(async () => { await expect(result.current.reload()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_WIRE' }) })
    expect(result.current.purchase?.state).toBe('paid')
    expect(result.current.error?.code).toBe('PURCHASE_BINDING_INVALID_WIRE')
    api.read = vi.fn().mockResolvedValue(wire(response('paid', OTHER)))
    await act(async () => { await expect(result.current.reload()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_WIRE' }) })
    expect(result.current.purchase?.buyerUserId).toBe(BUYER)
  })

  it('resets immediately on account scope change and ignores the previous account pending response', async () => {
    const api = client(), pending = deferred<unknown>(); api.commit = vi.fn(() => pending.promise)
    const rendered = render(<PurchaseProvider client={api} buyerUserId={BUYER} scopeKey="old" initialData={response()}><Probe /></PurchaseProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Pay original purchase' }))
    rendered.rerender(<PurchaseProvider client={api} buyerUserId={OTHER} scopeKey="new" initialData={null}><Probe /></PurchaseProvider>)
    expect(screen.getByRole('status').textContent).toBe('empty')
    await act(async () => { pending.resolve(wire(response('paid'))) })
    expect(screen.getByRole('status').textContent).toBe('empty')
  })

  it('ignores a retired client response when the transport instance changes', async () => {
    const old = client(), current = client(), pending = deferred<unknown>(); old.read = vi.fn(() => pending.promise)
    let result!: ReturnType<typeof usePurchase>
    function Capture() { result = usePurchase(); return <Probe /> }
    const view = render(<PurchaseProvider client={old} buyerUserId={BUYER} scopeKey="same" initialData={response()}><Capture /></PurchaseProvider>)
    let late!: Promise<PurchaseView>
    act(() => { late = result.reload() })
    view.rerender(<PurchaseProvider client={current} buyerUserId={BUYER} scopeKey="same" initialData={response()}><Capture /></PurchaseProvider>)
    await act(async () => { pending.resolve(wire(response('cancelled'))) })
    await expect(late).rejects.toMatchObject({ name: 'AbortError' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('ready')
  })

  it('does not mutate through a replaced transport before pending-source recovery runs', async () => {
    const old = client(), next = client(), pending = deferred<unknown>(); old.read = vi.fn(() => pending.promise)
    let state!: ReturnType<typeof usePurchase>
    function Attempt({ changed }: { changed: boolean }) {
      state = usePurchase()
      useLayoutEffect(() => { if (changed) state.commit().catch(() => undefined) }, [changed])
      return <p role="status">{state.needsReload ? 'refresh-required' : state.purchase?.state}</p>
    }
    const root = render(<PurchaseProvider client={old} buyerUserId={BUYER} scopeKey="same" initialData={response()}><Attempt changed={false} /></PurchaseProvider>)
    act(() => { void state.reload() })
    root.rerender(<PurchaseProvider client={next} buyerUserId={BUYER} scopeKey="same" initialData={response()}><Attempt changed /></PurchaseProvider>)
    expect(next.commit).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(wire(response('paid'))) })
    expect(screen.getByRole('status').textContent).toBe('refresh-required')
  })

  it('refuses a changed original line and a stale refund-status downgrade from a later read', async () => {
    const api = client(), changed = response('paid'); changed.purchase.lines[0]!.title = 'Different product'
    api.read = vi.fn().mockResolvedValue(wire(changed))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, response('paid')) })
    await act(async () => { await expect(result.current.reload()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_WIRE' }) })
    expect(result.current.purchase?.lines[0]?.title).toBe('Original product')
    expect(result.current.error?.code).toBe('PURCHASE_BINDING_INVALID_WIRE')
    const refunded = response('paid'); refunded.purchase.order.status = 'refunded'
    const second = renderHook(() => usePurchase(), { wrapper: wrapper(client(), refunded) })
    await act(async () => { await expect(second.result.current.reload()).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_WIRE' }) })
    expect(second.result.current.purchase?.order.status).toBe('refunded')
    expect(second.result.current.error?.code).toBe('PURCHASE_BINDING_INVALID_WIRE')
  })

  it('takes a purchase with or without splits, also when the server changes that', async () => {
    const seed = response('paid'), without = response('paid')
    without.purchase.order.splits = []
    expect(revivePurchaseView(wire(without.purchase)).order.splits).toEqual([])
    const wrong = purchase(); wrong.order.splits[0]!.amount = 1n
    expect(() => revivePurchaseView(wire(wrong))).toThrow(PurchaseBindingError)
    const api = client(); api.read = vi.fn().mockResolvedValue(wire(without))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, seed) })
    await act(async () => { await result.current.reload() })
    expect(result.current.error).toBeNull()
  })

  it('preserves original values when the server returns the same lines and splits in a different order', async () => {
    const seed = response('paid')
    seed.purchase.lines.push({ ...seed.purchase.lines[0]!, orderLineId: OTHER, variantId: PRODUCT })
    seed.purchase.order.lines.push({ ...seed.purchase.order.lines[0]!, id: OTHER, variantId: PRODUCT })
    seed.purchase.order.subtotal = 2000n; seed.purchase.order.total = 2100n
    seed.purchase.totalMinor = 2100n; seed.purchase.externalMinor = 1800n
    seed.purchase.order.splits.push({ ...seed.purchase.order.splits[0]!, id: PURCHASE, amount: 1000n })
    const reordered = structuredClone(seed)
    reordered.purchase.lines.reverse(); reordered.purchase.order.lines.reverse(); reordered.purchase.order.splits.reverse()
    const api = client(); api.read = vi.fn().mockResolvedValue(wire(reordered))
    const { result } = renderHook(() => usePurchase(), { wrapper: wrapper(api, seed) })
    await act(async () => { await result.current.reload() })
    expect(result.current.error).toBeNull()
    expect(result.current.purchase?.totalMinor).toBe(2100n)
  })

  it('retains an undiscovered prepare intent across a transport replacement without requiring an unknown ID read', async () => {
    const old = client(), next = client(), pending = deferred<unknown>()
    old.prepare = vi.fn(() => pending.promise)
    let state!: ReturnType<typeof usePurchase>
    function ReadState() { state = usePurchase(); return <p role="status">{state.purchase?.state ?? 'empty'}</p> }
    const root = render(<PurchaseProvider client={old} buyerUserId={BUYER} scopeKey="same"><ReadState /></PurchaseProvider>)
    act(() => { void state.prepare(input()) })
    root.rerender(<PurchaseProvider client={next} buyerUserId={BUYER} scopeKey="same"><ReadState /></PurchaseProvider>)
    await act(async () => { await expect(state.prepare({ ...input(), operationId: 'another' })).rejects.toMatchObject({ code: 'PURCHASE_BINDING_INVALID_STATE' }) })
    expect(next.prepare).not.toHaveBeenCalled()
    await act(async () => { await state.prepare(input()) })
    expect(next.prepare).toHaveBeenCalledWith(input())
    expect(next.read).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(wire(response('paid'))) })
    expect(screen.getByRole('status').textContent).toBe('ready')
  })

  it('keeps accessible live buttons disabled while mutation is pending and exposes safe errors', async () => {
    const api = client(), pending = deferred<unknown>(); api.cancel = vi.fn(() => pending.promise)
    render(<PurchaseProvider client={api} buyerUserId={BUYER} scopeKey="ui" initialData={response()}><Probe /></PurchaseProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel original purchase' }))
    expect(screen.getByRole('button', { name: 'Pay original purchase' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel original purchase' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { pending.reject(new Error('secret-address-provider-token')) })
    expect(screen.getByRole('alert').textContent).toBe('PURCHASE_BINDING_TRANSPORT')
    expect(screen.queryByText('secret-address-provider-token')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('paid'))
  })
})
