import { StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ProgramProvider, usePrograms, reviveProgramWorkspace, ProgramBindingError, isProgramBindingError,
  type ProgramBrowserClient, type ProgramWorkspace } from './index.js'

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const LINK = '11111111-1111-4111-8111-111111111111', ENROLL = '22222222-2222-4222-8222-222222222222'
const ACCOUNT = '33333333-3333-4333-8333-333333333333', CREDIT = '44444444-4444-4444-8444-444444444444'
const CONVERSION = '55555555-5555-4555-8555-555555555555', GRANT = '66666666-6666-4666-8666-666666666666'
const COUPON = '77777777-7777-4777-8777-777777777777', REFERRAL = '88888888-8888-4888-8888-888888888888'
const PAYOUT = '99999999-9999-4999-8999-999999999999'
const at = () => new Date('2026-09-24T10:00:00.000Z')
function workspace(owner = OWNER): ProgramWorkspace {
  return { ownerUserId: owner,
    programs: [{ programKey: 'partners', kind: 'affiliate', currency: 'EUR', accountPurpose: 'affiliate-cash', accountKind: 'cash', termsVersion: 'terms-v1' },
      { programKey: 'friends', kind: 'referral', currency: 'USD', accountPurpose: 'referral-credit', accountKind: 'credit', termsVersion: 'referral-v1' }],
    enrollment: { id: ENROLL, userId: owner, status: 'active', termsVersion: 'terms-v1', termsAcceptedAt: at(), enrolledAt: at(), suspendedAt: null, suspensionReason: null },
    links: { items: [{ id: LINK, ownerUserId: owner, programKey: 'partners', kind: 'affiliate', code: 'A'.repeat(32), targetPath: '/products/example', active: true, createdAt: at() }], nextCursor: null },
    conversions: { items: [{ id: CONVERSION, checkoutId: 'original-purchase', programKey: 'partners', kind: 'affiliate', beneficiaryUserId: owner,
      state: 'credited', currency: 'EUR', nominalMinor: 199n, creditedMinor: 199n, reversedMinor: 10n, reason: null,
      signalCodes: [], accountId: ACCOUNT, creditId: CREDIT, matureAt: at(), withdrawableAt: at(), createdAt: at() }], nextCursor: null },
    welcomes: [{ id: GRANT, userId: owner, programKey: 'friends', beneficiaryUserId: OTHER, referralId: REFERRAL,
      bindingState: 'accepted', incentiveState: 'issued', reason: null, promotionId: COUPON, promotionCode: 'WELCOME',
      promotionSealedAt: at(), amountMinor: 500n, currency: 'USD', expiresAt: new Date('2026-10-01T10:00:00.000Z'), createdAt: at() }],
    balances: [{ account: { id: ACCOUNT, ownerRef: owner, purpose: 'affiliate-cash', currency: 'EUR', kind: 'cash', status: 'active', createdAt: at() },
      pendingMinor: 0n, maturedMinor: 189n, carriedDebtMinor: 0n, withdrawableMinor: 189n, lifetimeEarnedMinor: 199n }],
    payouts: [{ payoutId: PAYOUT, funding: { kind: 'account', accountId: ACCOUNT, ownerRef: owner }, amountMinor: 100n,
      currency: 'EUR', provider: 'configured-provider', recipient: { kind: 'account', id: 'verified-recipient' },
      state: 'cancelled', providerRef: null, errorCode: null }],
  }
}
function empty(): ProgramWorkspace {
  return { ...workspace(), enrollment: null, links: { items: [], nextCursor: null }, conversions: { items: [], nextCursor: null }, welcomes: [], balances: [], payouts: [] }
}
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item))
function client(): ProgramBrowserClient {
  return { read: vi.fn().mockResolvedValue(wire(workspace())), enroll: vi.fn().mockResolvedValue(wire(workspace())),
    createLink: vi.fn().mockResolvedValue(wire(workspace())), setLinkActive: vi.fn().mockResolvedValue(wire(workspace())),
    requestPayout: vi.fn().mockResolvedValue(wire(workspace())), cancelPayout: vi.fn().mockResolvedValue(wire(workspace())),
    mature: vi.fn().mockResolvedValue(wire(workspace())) }
}
function wrapper(api: ProgramBrowserClient, seed: ProgramWorkspace | null = workspace()) {
  return ({ children }: { children: ReactNode }) => <StrictMode><ProgramProvider userId={OWNER} scopeKey="original-session" client={api} initialData={seed}>{children}</ProgramProvider></StrictMode>
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const linkInput = () => ({ operationId: 'original-link', programKey: 'partners', kind: 'affiliate' as const, targetPath: '/products/example' })
function Surface() {
  const state = usePrograms()
  return <section aria-busy={state.pending}>
    <p role="status" aria-label="Membership">{state.data?.enrollment?.status ?? 'empty'}</p>
    <output aria-label="Original program balance">{state.data?.balances[0]?.maturedMinor.toString() ?? ''}</output>
    <button disabled={state.pending || state.needsReload} onClick={() => void state.createLink(linkInput())}>Create sharing link</button>
    <button disabled={state.pending} onClick={() => void state.reload()}>Read program status</button>
    {state.error && <p role="alert">{state.error.code}</p>}
  </section>
}

describe('program native wire boundary', () => {
  it('copies native and decimal-wire amounts/dates without inventing balances or coupon states', () => {
    const source = workspace(), result = reviveProgramWorkspace(wire(source))
    expect(result).toEqual(source)
    result.links.items[0]!.targetPath = '/changed'; result.enrollment!.enrolledAt.setUTCFullYear(2000)
    expect(source.links.items[0]?.targetPath).toBe('/products/example')
    expect(source.enrollment?.enrolledAt.getUTCFullYear()).toBe(2026)
    expect(reviveProgramWorkspace(empty())).toEqual(empty())
  })
  it('keeps native frozen account values and exact integer strings above the safe-number boundary', () => {
    const source = workspace(); source.balances[0]!.account.status = 'frozen'
    source.balances[0]!.maturedMinor = 9007199254740993n; source.balances[0]!.withdrawableMinor = 9007199254740993n
    expect(reviveProgramWorkspace(wire(source)).balances[0]?.withdrawableMinor).toBe(9007199254740993n)
    expect(reviveProgramWorkspace(source).balances[0]?.account.status).toBe('frozen')
    expect(() => reviveProgramWorkspace({ ...source, balances: [{ ...source.balances[0], maturedMinor: 9007199254740992 }] })).toThrow(ProgramBindingError)
  })
  it('rejects another user profile, links, conversions, coupon, account and payout inside the same workspace', () => {
    const source = workspace()
    const bad = [
      { ...source, enrollment: { ...source.enrollment!, userId: OTHER } },
      { ...source, links: { ...source.links, items: [{ ...source.links.items[0]!, ownerUserId: OTHER }] } },
      { ...source, conversions: { ...source.conversions, items: [{ ...source.conversions.items[0]!, beneficiaryUserId: OTHER }] } },
      { ...source, welcomes: [{ ...source.welcomes[0]!, userId: OTHER }] },
      { ...source, balances: [{ ...source.balances[0]!, account: { ...source.balances[0]!.account, ownerRef: OTHER } }] },
      { ...source, payouts: [{ ...source.payouts[0]!, funding: { kind: 'account', accountId: ACCOUNT, ownerRef: OTHER } }] },
    ]
    for (const value of bad) expect(() => reviveProgramWorkspace(value)).toThrow(ProgramBindingError)
  })
  it('rejects missing/sparse/oversized fields and native state inconsistencies without echoing sensitive payloads', () => {
    const source = workspace()
    const bad = [null, { ...source, balances: new Array(1) }, { ...source, balances: [{ ...source.balances[0], pendingMinor: undefined }] },
      { ...source, links: { ...source.links, items: [{ ...source.links.items[0]!, targetPath: '/x/..//external.example' }] } },
      { ...source, conversions: { ...source.conversions, items: [{ ...source.conversions.items[0]!, reversedMinor: 200n }] } },
      { ...source, welcomes: [{ ...source.welcomes[0]!, promotionSealedAt: null }] },
      { ...source, balances: [{ ...source.balances[0]!, account: { ...source.balances[0]!.account, purpose: 'seller-payables' } }] },
      { ...source, payouts: [{ ...source.payouts[0]!, currency: 'USD' }] },
      { ...source, extra: Array.from({ length: 6 }, () => '€'.repeat(32768)) },
      JSON.parse('{"__proto__":{"token":"private-secret"}}')]
    for (const value of bad) {
      try { reviveProgramWorkspace(value); throw new Error('unexpected acceptance') }
      catch (error) { expect(isProgramBindingError(error)).toBe(true); expect((error as Error).message).not.toContain('private-secret') }
    }
  })
  it('keeps an expired gift separate from a valid accepted referral and preserves unknown payout state', () => {
    const source = workspace()
    source.welcomes[0] = { ...source.welcomes[0]!, incentiveState: 'expired', reason: 'INCENTIVE_EXPIRED', promotionId: null, promotionCode: null, promotionSealedAt: null }
    source.payouts[0] = { ...source.payouts[0]!, state: 'unknown', errorCode: 'OUTCOME_UNCERTAIN' }
    expect(reviveProgramWorkspace(source)).toEqual(source)
  })
  it('keeps original expiry for a late processed excluded signup without inventing a new gift window', () => {
    const source = workspace()
    source.welcomes[0] = { ...source.welcomes[0]!, beneficiaryUserId: null, referralId: null,
      bindingState: 'excluded', incentiveState: 'none', reason: 'SIGNUP_WINDOW_EXPIRED',
      promotionId: null, promotionCode: null, promotionSealedAt: null,
      expiresAt: new Date('2026-09-01T10:00:00.000Z'), createdAt: at() }
    expect(reviveProgramWorkspace(wire(source))).toEqual(source)
  })
  it('rejects fabricated accepted or held welcome relationships but permits unattributed exclusions', () => {
    const source = workspace()
    for (const change of [{ referralId: null }, { beneficiaryUserId: null },
      { bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', beneficiaryUserId: null,
        promotionId: null, promotionCode: null, promotionSealedAt: null }]) {
      expect(() => reviveProgramWorkspace({ ...source, welcomes: [{ ...source.welcomes[0]!, ...change }] })).toThrow(ProgramBindingError)
    }
    source.welcomes[0] = { ...source.welcomes[0]!, bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', referralId: null,
      promotionId: null, promotionCode: null, promotionSealedAt: null }
    expect(reviveProgramWorkspace(source)).toEqual(source)
  })
  it('cannot associate a displayed conversion with a different declared program account', () => {
    const source = workspace()
    source.programs.push({ ...source.programs[0]!, programKey: 'other-partners', accountPurpose: 'other-earnings' })
    source.balances[0]!.account.purpose = 'other-earnings'
    expect(() => reviveProgramWorkspace(source)).toThrow(ProgramBindingError)
    source.balances = []
    source.payouts = []
    expect(reviveProgramWorkspace(source).conversions.items[0]?.accountId).toBe(ACCOUNT)
  })
  it('validates its own structural error without leaking original transport text', () => {
    const error = new ProgramBindingError('PROGRAM_BINDING_TRANSPORT')
    expect(isProgramBindingError({ name: error.name, code: error.code, message: error.message })).toBe(true)
    expect(isProgramBindingError({ name: error.name, code: 'WRONG', message: '' })).toBe(false)
    expect(isProgramBindingError({ name: error.name, code: error.code, message: 'private-remote-detail' })).toBe(false)
  })
})

describe('owner program provider', () => {
  it('requires context and renders an SSR/StrictMode seed without any mount read or mutation', () => {
    expect(() => renderHook(() => usePrograms())).toThrow(ProgramBindingError)
    const api = client()
    const html = renderToString(<ProgramProvider client={api} userId={OWNER} scopeKey="ssr" initialData={workspace()}><Surface /></ProgramProvider>)
    expect(html).toContain('active'); expect(html).toContain('189')
    const { result } = renderHook(() => usePrograms(), { wrapper: wrapper(api) })
    expect(result.current.data).toEqual(workspace())
    expect(api.read).not.toHaveBeenCalled(); expect(api.enroll).not.toHaveBeenCalled()
  })
  it('copies all native mutation inputs and uses the actual configured server client methods', async () => {
    const api = client(), { result } = renderHook(() => usePrograms(), { wrapper: wrapper(api) })
    await act(async () => { await result.current.enroll({ accepted: true, termsVersion: 'terms-v1' }) })
    const input = linkInput()
    await act(async () => { const pending = result.current.createLink(input); input.targetPath = '/changed'; await pending })
    expect(api.createLink).toHaveBeenCalledWith(linkInput())
    await act(async () => { await result.current.setLinkActive({ linkId: LINK, active: false }) })
    expect(api.setLinkActive).toHaveBeenCalledWith({ linkId: LINK, active: false })
    await act(async () => { await result.current.requestPayout({ operationId: 'original-payout', programKey: 'partners', currency: 'EUR', amountMinor: 100n }) })
    expect(api.requestPayout).toHaveBeenCalledWith({ operationId: 'original-payout', programKey: 'partners', currency: 'EUR', amountMinor: 100n })
    await act(async () => { await result.current.cancelPayout(PAYOUT); await result.current.mature('partners', 'EUR') })
    expect(api.cancelPayout).toHaveBeenCalledWith(PAYOUT); expect(api.mature).toHaveBeenCalledWith('partners', 'EUR')
    expect(api.read).not.toHaveBeenCalled()
  })
  it('refuses malformed calls and credit cashout without reaching transport', async () => {
    const api = client(), { result } = renderHook(() => usePrograms(), { wrapper: wrapper(api) })
    await act(async () => {
      await expect(result.current.enroll({ accepted: false as unknown as true, termsVersion: 'terms-v1' })).rejects.toMatchObject({ code: 'PROGRAM_BINDING_INVALID_WIRE' })
      await expect(result.current.createLink({ ...linkInput(), targetPath: '//external.example' })).rejects.toMatchObject({ code: 'PROGRAM_BINDING_INVALID_WIRE' })
      await expect(result.current.requestPayout({ operationId: 'credit-cash', programKey: 'friends', currency: 'USD', amountMinor: 100n })).rejects.toMatchObject({ code: 'PROGRAM_BINDING_INVALID_STATE' })
    })
    expect(api.enroll).not.toHaveBeenCalled(); expect(api.createLink).not.toHaveBeenCalled(); expect(api.requestPayout).not.toHaveBeenCalled()
  })
  it('prevents duplicate mutation and exposes accessible busy state without minting a replacement operation', async () => {
    const api = client(), pending = deferred<unknown>(); api.createLink = vi.fn(() => pending.promise)
    render(<ProgramProvider client={api} userId={OWNER} scopeKey="buttons" initialData={workspace()}><Surface /></ProgramProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Create sharing link' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create sharing link' }))
    expect(api.createLink).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Create sharing link' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { pending.resolve(wire(workspace())) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create sharing link' }).hasAttribute('disabled')).toBe(false))
  })
  it('retains original data/intent after an ambiguous mutation and allows only explicit read recovery then identical retry', async () => {
    const api = client(); api.createLink = vi.fn().mockRejectedValueOnce(new Error('private-provider-token')).mockResolvedValue(wire(workspace()))
    const { result } = renderHook(() => usePrograms(), { wrapper: wrapper(api) })
    await act(async () => { await expect(result.current.createLink(linkInput())).rejects.toMatchObject({ code: 'PROGRAM_BINDING_TRANSPORT' }) })
    expect(result.current.error?.message).toBe("That didn't work. Please check how it stands before you try again."); expect(result.current.needsReload).toBe(true)
    expect(result.current.data?.balances[0]?.maturedMinor).toBe(189n)
    await act(async () => { await expect(result.current.createLink({ ...linkInput(), operationId: 'replacement' })).rejects.toMatchObject({ code: 'PROGRAM_BINDING_INVALID_STATE' }) })
    expect(api.createLink).toHaveBeenCalledTimes(1)
    await act(async () => { await result.current.reload(); await result.current.createLink(linkInput()) })
    expect(api.read).toHaveBeenCalledTimes(1); expect(api.createLink).toHaveBeenCalledTimes(2)
    expect(api.createLink).toHaveBeenLastCalledWith(linkInput())
  })
  it('clears old owner data immediately and discards the late old response', async () => {
    const api = client(), pending = deferred<unknown>(); api.read = vi.fn(() => pending.promise)
    let state!: ReturnType<typeof usePrograms>
    function Capture() { state = usePrograms(); return <Surface /> }
    const root = render(<ProgramProvider client={api} userId={OWNER} scopeKey="scope"><Capture /></ProgramProvider>)
    act(() => { void state.reload() })
    root.rerender(<ProgramProvider client={api} userId={OTHER} scopeKey="new-scope"><Capture /></ProgramProvider>)
    expect(screen.getByRole('status', { name: 'Membership' }).textContent).toBe('empty')
    expect(screen.getByRole('status', { name: 'Original program balance' }).textContent).toBe('')
    await act(async () => { pending.resolve(wire(workspace())) })
    expect(state.data).toBeNull()
  })
  it('blocks replacement-client mutations at layout-effect time until authoritative read recovery', async () => {
    const old = client(), next = client()
    function Automatic({ action }: { action: boolean }) {
      const state = usePrograms()
      useLayoutEffect(() => { if (action) void state.createLink(linkInput()) }, [action, state.createLink])
      return <p role="status">{state.needsReload ? 'read-required' : 'ready'}</p>
    }
    const root = render(<ProgramProvider client={old} userId={OWNER} scopeKey="same" initialData={workspace()}><Automatic action={false} /></ProgramProvider>)
    root.rerender(<ProgramProvider client={next} userId={OWNER} scopeKey="same" initialData={workspace()}><Automatic action /></ProgramProvider>)
    expect(next.createLink).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('read-required')
  })
  it('does not accept foreign results, mutate internal copies or let an old response overwrite a new client', async () => {
    const api = client(), pending = deferred<unknown>(); api.read = vi.fn(() => pending.promise)
    let state!: ReturnType<typeof usePrograms>
    function Capture() { state = usePrograms(); return null }
    const root = render(<ProgramProvider client={api} userId={OWNER} scopeKey="same" initialData={workspace()}><Capture /></ProgramProvider>)
    state.data!.links.items[0]!.targetPath = '/mutated-consumer'
    act(() => { void state.reload() })
    const next = client(); next.read = vi.fn().mockResolvedValue(wire(workspace(OTHER)))
    root.rerender(<ProgramProvider client={next} userId={OWNER} scopeKey="same" initialData={workspace()}><Capture /></ProgramProvider>)
    await act(async () => { await expect(state.reload()).rejects.toMatchObject({ code: 'PROGRAM_BINDING_INVALID_WIRE' }) })
    expect(state.data?.links.items[0]?.targetPath).toBe('/products/example')
    expect(state.error?.code).toBe('PROGRAM_BINDING_INVALID_WIRE')
    await act(async () => { pending.resolve(wire(empty())) })
    expect(state.data?.enrollment?.status).toBe('active')
  })
})
