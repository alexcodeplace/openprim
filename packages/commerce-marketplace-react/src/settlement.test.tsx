import { StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SellerSettlementProvider, useSellerSettlement, reviveSellerWorkspace, SellerBindingError, isSellerBindingError,
  type SellerWorkspaceClient, type SellerWorkspace } from './settlement.js'

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const VENDOR = '11111111-1111-4111-8111-111111111111', ACCOUNT = '22222222-2222-4222-8222-222222222222'
const TERMS = '33333333-3333-4333-8333-333333333333', EARNING = '44444444-4444-4444-8444-444444444444'
const PURCHASE = '55555555-5555-4555-8555-555555555555', ORDER = '66666666-6666-4666-8666-666666666666'
const CREDIT = '77777777-7777-4777-8777-777777777777', PAYOUT = '88888888-8888-4888-8888-888888888888'
const DESTINATION = '99999999-9999-4999-8999-999999999999'
const now = new Date('2026-09-24T10:00:00.000Z')
function workspace(): SellerWorkspace {
  return { profile: { vendorId: VENDOR, ownerUserId: OWNER, name: 'Original Seller', status: 'approved',
    origin: { name: 'Warehouse', line1: 'Original Street', city: 'City', postalCode: '', country: 'DE' },
    merchandiseFeeBasisPoints: 1000, shippingFeeBasisPoints: 0, settlementPolicyRef: TERMS, createdAt: now,
    services: [{ id: 'delivery', vendorId: VENDOR, method: 'delivery', currency: 'EUR', priceMode: 'inclusive',
      amountMinor: 100n, freeThresholdMinor: null, countries: ['DE'] }] },
    balances: [{ account: { id: ACCOUNT, ownerRef: OWNER, purpose: `seller:${VENDOR}`, currency: 'EUR', kind: 'cash', status: 'active', createdAt: now },
      pendingMinor: 0n, maturedMinor: 900n, carriedDebtMinor: 0n, withdrawableMinor: 900n, lifetimeEarnedMinor: 1000n }],
    earnings: { items: [{ id: EARNING, purchaseId: PURCHASE, orderId: ORDER, vendorId: VENDOR, ownerUserId: OWNER,
      accountId: ACCOUNT, currency: 'EUR', settlementPolicyRef: TERMS, originalMinor: 1000n, reversedMinor: 100n,
      creditId: CREDIT, paidAt: now, matureAt: now, confirmedAt: now, withdrawableAt: now, confirmationRef: 'actual-confirmation' }], nextCursor: null },
    payouts: { items: [{ payoutId: PAYOUT, vendorId: VENDOR, destinationId: DESTINATION, settlementPolicyRef: TERMS,
      operationId: 'original-request', createdAt: now, funding: { kind: 'account', accountId: ACCOUNT, ownerRef: OWNER },
      amountMinor: 100n, currency: 'EUR', provider: 'fixture', recipient: { kind: 'account', id: 'verified-recipient' },
      state: 'ready', providerRef: null, errorCode: null }], nextCursor: null },
    destinations: [{ id: DESTINATION, vendorId: VENDOR, provider: 'fixture', currency: 'EUR', recipient: { kind: 'account', id: 'verified-recipient' }, verifiedAt: now }],
  }
}
const empty = (): SellerWorkspace => ({ profile: null, balances: [], earnings: { items: [], nextCursor: null }, payouts: { items: [], nextCursor: null }, destinations: [] })
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item))
function client(): SellerWorkspaceClient {
  return { read: vi.fn().mockResolvedValue(wire(workspace())), apply: vi.fn().mockResolvedValue(wire(workspace())),
    saveShipping: vi.fn().mockResolvedValue(wire(workspace())), requestPayout: vi.fn().mockResolvedValue(wire(workspace())),
    cancelPayout: vi.fn().mockResolvedValue(wire(workspace())), mature: vi.fn().mockResolvedValue(wire(workspace())) }
}
function wrap(api: SellerWorkspaceClient, initial: SellerWorkspace | null = workspace()) {
  return ({ children }: { children: ReactNode }) => <StrictMode><SellerSettlementProvider client={api} userId={OWNER} scopeKey="signed-session"
    initialData={initial}>{children}</SellerSettlementProvider></StrictMode>
}
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
function Surface() {
  const state = useSellerSettlement()
  return <section aria-busy={state.pending}>
    <p role="status" aria-label="Seller profile">{state.data?.profile?.name ?? 'empty'}</p>
    <output aria-label="Withdrawable balance">{state.data?.balances[0]?.withdrawableMinor.toString() ?? ''}</output>
    <button disabled={state.pending || state.needsReload} onClick={() => void state.requestPayout({ operationId: 'same-payout', currency: 'EUR', amountMinor: 100n })}>Request payout review</button>
    <button disabled={state.pending} onClick={() => void state.reload()}>Read actual state</button>
    {state.error && <p role="alert">{state.error.code}</p>}
  </section>
}

describe('native seller workspace revival', () => {
  it('revives exact money/dates and keeps frozen accounts readable without inventing a zero balance', () => {
    const value = workspace(); value.profile!.status = 'suspended'; value.balances[0]!.account.status = 'frozen'
    expect(reviveSellerWorkspace(wire(value))).toEqual(value)
    const copied = reviveSellerWorkspace(value)
    copied.profile!.name = 'Changed'; copied.balances[0]!.account.createdAt.setUTCFullYear(2000)
    expect(value.profile!.name).toBe('Original Seller'); expect(value.balances[0]!.account.createdAt.getUTCFullYear()).toBe(2026)
    expect(copied.balances[0]!.withdrawableMinor).toBe(900n)
  })
  it('preserves distinct currencies and does not collapse their account amounts', () => {
    const value = workspace(), other = structuredClone(value.balances[0]!)
    other.account.id = OTHER; other.account.currency = 'USD'; other.maturedMinor = 9007199254740993n; other.withdrawableMinor = 9007199254740993n
    value.balances.push(other)
    expect(reviveSellerWorkspace(wire(value)).balances.map(item => item.maturedMinor)).toEqual([900n, 9007199254740993n])
  })
  it('rejects mismatched ownership/source/nullable proof and all malformed money arrays', () => {
    const original = workspace()
    const wrong = structuredClone(original); wrong.earnings.items[0]!.vendorId = OTHER
    const account = structuredClone(original); account.balances[0]!.account.ownerRef = OTHER
    const payout = structuredClone(original); payout.payouts.items[0] = { ...payout.payouts.items[0]!, funding: { kind: 'affiliate', ownerId: OWNER, enrollmentId: OTHER } }
    const malformed = [null, { ...original, balances: new Array(1) }, { ...original, profile: null }, wrong, account, payout,
      { ...original, balances: [{ ...original.balances[0], maturedMinor: undefined }] },
      { ...original, balances: [{ ...original.balances[0], pendingMinor: -1n }] },
      { ...original, earnings: { ...original.earnings, items: [{ ...original.earnings.items[0], creditId: null }] } },
      { ...original, destinations: [{ ...original.destinations[0], verifiedAt: new Date(NaN) }] },
      JSON.parse('{"__proto__":{"secret":"private-recipient"}}'),
    ]
    for (const value of malformed) {
      try { reviveSellerWorkspace(value); throw new Error('unexpected acceptance') }
      catch (error) { expect(isSellerBindingError(error)).toBe(true); expect((error as Error).message).not.toContain('private-recipient') }
    }
    expect(reviveSellerWorkspace(empty())).toEqual(empty())
  })
  it('enforces the copied-wire ceiling in UTF-8 bytes before discarding unknown fields', () => {
    const oversized = { ...workspace(), extra: Array.from({ length: 6 }, () => '€'.repeat(32768)) }
    expect(() => reviveSellerWorkspace(oversized)).toThrow(SellerBindingError)
    const bounded = reviveSellerWorkspace({ ...workspace(), extra: '€'.repeat(100) })
    expect(bounded.profile?.vendorId).toBe(VENDOR)
  })

  it('validates its structural error rather than displaying raw transport text', () => {
    const error = new SellerBindingError('SELLER_BINDING_TRANSPORT')
    expect(isSellerBindingError({ name: error.name, code: error.code, message: error.message })).toBe(true)
    expect(isSellerBindingError({ name: error.name, code: error.code, message: 'private provider message' })).toBe(false)
  })
})

describe('seller workspace provider', () => {
  it('requires context and renders SSR/StrictMode seed with no mount fetch', () => {
    expect(() => renderHook(() => useSellerSettlement())).toThrow(SellerBindingError)
    const api = client()
    const html = renderToString(<SellerSettlementProvider client={api} userId={OWNER} scopeKey="ssr" initialData={workspace()}><Surface /></SellerSettlementProvider>)
    expect(html).toContain('Original Seller'); expect(html).toContain('900')
    const { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api) })
    expect(result.current.data?.profile?.vendorId).toBe(VENDOR)
    expect(api.read).not.toHaveBeenCalled()
  })
  it('performs bounded read-only pagination and no mutation on refresh', async () => {
    const api = client(), { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api, null) })
    await act(async () => { await result.current.reload({ earnings: { limit: 1, cursor: { id: EARNING, createdAt: now } }, payouts: { limit: 10 } }) })
    expect(api.read).toHaveBeenCalledWith({ earnings: { limit: 1, cursor: { id: EARNING, createdAt: now } }, payouts: { limit: 10 } })
    expect(api.requestPayout).not.toHaveBeenCalled()
    expect(result.current.data?.profile?.name).toBe('Original Seller')
  })
  it('suppresses duplicate payout requests and copies original native operation fields', async () => {
    const api = client(), pending = deferred<unknown>(); api.requestPayout = vi.fn(() => pending.promise)
    const { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api) })
    const input = { operationId: 'same-request', currency: 'EUR', amountMinor: 100n }
    let first!: Promise<SellerWorkspace>
    act(() => { first = result.current.requestPayout(input) })
    input.operationId = 'mutated'; input.amountMinor = 900n
    await act(async () => { await expect(result.current.requestPayout(input)).rejects.toMatchObject({ code: 'SELLER_BINDING_BUSY' }) })
    expect(api.requestPayout).toHaveBeenCalledTimes(1)
    expect(api.requestPayout).toHaveBeenCalledWith({ operationId: 'same-request', currency: 'EUR', amountMinor: 100n })
    await act(async () => { pending.resolve(wire(workspace())); await first })
    expect(result.current.data?.payouts.items[0]?.state).toBe('ready')
  })
  it('requires a read after ambiguous mutation and never guesses approval or paid status', async () => {
    const api = client(); api.requestPayout = vi.fn().mockRejectedValue(new Error('bank secret source'))
    const { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api) })
    await act(async () => { await expect(result.current.requestPayout({ operationId: 'original', currency: 'EUR', amountMinor: 100n })).rejects.toMatchObject({ code: 'SELLER_BINDING_TRANSPORT' }) })
    expect(result.current.needsReload).toBe(true)
    expect(result.current.error?.message).toBe("That didn't work. Please check how it stands before you try again.")
    await act(async () => { await expect(result.current.cancelPayout(PAYOUT)).rejects.toMatchObject({ code: 'SELLER_BINDING_REFRESH_REQUIRED' }) })
    expect(api.cancelPayout).not.toHaveBeenCalled()
    await act(async () => { await result.current.reload() })
    expect(result.current.needsReload).toBe(false)
    expect(result.current.data?.balances[0]?.maturedMinor).toBe(900n)
    expect(api.requestPayout).toHaveBeenCalledTimes(1)
  })
  it('copies seller application and shipping inputs and never forwards client-owned vendor identity', async () => {
    const api = client(), { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api, empty()) })
    await act(async () => { await result.current.apply({ operationId: 'apply-once', name: 'Original Seller', vendorId: OTHER } as { operationId: string; name: string }) })
    expect(api.apply).toHaveBeenCalledWith({ operationId: 'apply-once', name: 'Original Seller' })
    const data = workspace()
    const { vendorId: _vendorId, ...service } = data.profile!.services[0]!
    const shipping = { origin: data.profile!.origin!, services: [service] }
    await act(async () => { await result.current.saveShipping(shipping) })
    expect(api.saveShipping).toHaveBeenCalledWith(shipping)
    await act(async () => { await result.current.cancelPayout(PAYOUT); await result.current.mature('EUR') })
    expect(api.cancelPayout).toHaveBeenCalledWith(PAYOUT); expect(api.mature).toHaveBeenCalledWith('EUR')
  })
  it('rejects a different owner response without exposing it or replacing actual data', async () => {
    const api = client(), foreign = workspace(); foreign.profile!.ownerUserId = OTHER; foreign.balances = []; foreign.earnings.items = []; foreign.payouts.items = []
    api.read = vi.fn().mockResolvedValue(wire(foreign))
    const { result } = renderHook(() => useSellerSettlement(), { wrapper: wrap(api) })
    await act(async () => { await expect(result.current.reload()).rejects.toMatchObject({ code: 'SELLER_BINDING_INVALID_WIRE' }) })
    expect(result.current.data?.profile?.ownerUserId).toBe(OWNER)
    expect(result.current.error?.code).toBe('SELLER_BINDING_INVALID_WIRE')
  })
  it('requires read recovery immediately on transport replacement, before passive effects run', async () => {
    const first = client(), second = client()
    function Attempt({ changed }: { changed: boolean }) {
      const state = useSellerSettlement()
      useLayoutEffect(() => { if (changed) void state.requestPayout({ operationId: 'layout-request', currency: 'EUR', amountMinor: 100n }) }, [changed])
      return <p role="status">{state.needsReload ? 'refresh-required' : 'ready'}</p>
    }
    const root = render(<SellerSettlementProvider client={first} userId={OWNER} scopeKey="same" initialData={workspace()}><Attempt changed={false} /></SellerSettlementProvider>)
    root.rerender(<SellerSettlementProvider client={second} userId={OWNER} scopeKey="same" initialData={workspace()}><Attempt changed /></SellerSettlementProvider>)
    expect(second.requestPayout).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('refresh-required')
  })

  it('resets account state immediately and discards the prior owner response', async () => {
    const api = client(), pending = deferred<unknown>(); api.requestPayout = vi.fn(() => pending.promise)
    const root = render(<SellerSettlementProvider client={api} userId={OWNER} scopeKey="old" initialData={workspace()}><Surface /></SellerSettlementProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Request payout review' }))
    expect(screen.getByRole('button', { name: 'Request payout review' }).hasAttribute('disabled')).toBe(true)
    root.rerender(<SellerSettlementProvider client={api} userId={OTHER} scopeKey="new" initialData={empty()}><Surface /></SellerSettlementProvider>)
    expect(screen.getByRole('status', { name: 'Seller profile' }).textContent).toBe('empty')
    expect(screen.getByRole('status', { name: 'Withdrawable balance' }).textContent).toBe('')
    await act(async () => { pending.resolve(wire(workspace())) })
    expect(screen.getByRole('status', { name: 'Seller profile' }).textContent).toBe('empty')
    expect(screen.getByRole('status', { name: 'Withdrawable balance' }).textContent).toBe('')
  })
})
