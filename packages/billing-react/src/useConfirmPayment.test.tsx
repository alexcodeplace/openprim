import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PaymentUiContext, type PaymentConfirmResult, type PaymentUiContextValue } from './context'
import { PaymentConfirmError } from './errors'
import { useConfirmPayment } from './useConfirmPayment'

function wrap(value: PaymentUiContextValue) {
  return ({ children }: { children: ReactNode }) => (
    <PaymentUiContext.Provider value={value}>{children}</PaymentUiContext.Provider>
  )
}

describe('useConfirmPayment', () => {
  it('throws PaymentProviderError outside a provider', () => {
    expect(() => renderHook(() => useConfirmPayment())).toThrow(/provider/i)
  })

  it('happy path → status succeeded, returns { kind: succeeded }', async () => {
    const confirm = vi.fn(async (): Promise<PaymentConfirmResult> => ({ kind: 'succeeded' }))
    const { result } = renderHook(() => useConfirmPayment(), {
      wrapper: wrap({ ready: true, confirm, error: null }),
    })
    let res: PaymentConfirmResult | undefined
    await act(async () => {
      res = await result.current.confirm({ returnUrl: 'https://x/return' })
    })
    expect(res).toEqual({ kind: 'succeeded' })
    expect(result.current.status).toBe('succeeded')
  })

  it('a payment on its way → status processing, not confirming, succeeded or error', async () => {
    const confirm = vi.fn(async (): Promise<PaymentConfirmResult> => ({ kind: 'processing' }))
    const { result } = renderHook(() => useConfirmPayment(), {
      wrapper: wrap({ ready: true, confirm, error: null }),
    })
    await act(async () => {
      expect(await result.current.confirm({ returnUrl: 'https://x/return' })).toEqual({ kind: 'processing' })
    })
    expect(result.current.status).toBe('processing')
    expect(result.current.error).toBeNull()
  })

  it('declined → status error, returns { kind: error }, NO throw', async () => {
    const confirm = vi.fn(
      async (): Promise<PaymentConfirmResult> => ({ kind: 'error', error: new PaymentConfirmError('declined', 'card_declined') }),
    )
    const { result } = renderHook(() => useConfirmPayment(), {
      wrapper: wrap({ ready: true, confirm, error: null }),
    })
    let res: PaymentConfirmResult | undefined
    await act(async () => {
      res = await result.current.confirm({ returnUrl: 'https://x/return' })
    })
    expect(res?.kind).toBe('error')
    expect(result.current.status).toBe('error')
    expect(result.current.error?.code).toBe('card_declined')
  })

  it('double-submit guard: a second confirm while in-flight does NOT invoke the PSP confirm twice', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const confirm = vi.fn(async (): Promise<PaymentConfirmResult> => {
      await gate
      return { kind: 'succeeded' }
    })
    const { result } = renderHook(() => useConfirmPayment(), {
      wrapper: wrap({ ready: true, confirm, error: null }),
    })
    await act(async () => {
      void result.current.confirm({ returnUrl: 'https://x/return' }) // first, in-flight
      void result.current.confirm({ returnUrl: 'https://x/return' }) // second, must be ignored
      release()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it.each(['throw', 'reject'] as const)('returns a redacted failure and leaves confirming after a provider %s', async kind => {
    const confirm = vi.fn<PaymentUiContextValue['confirm']>(() => {
      if (kind === 'throw') throw new Error('private provider diagnostic')
      return Promise.reject(new Error('private provider diagnostic'))
    })
    const { result } = renderHook(() => useConfirmPayment(), { wrapper: wrap({ ready: true, confirm, error: null }) })
    let outcome: PaymentConfirmResult | undefined
    await act(async () => { outcome = await result.current.confirm({ returnUrl: 'https://example.com/return' }) })
    expect(outcome).toMatchObject({ kind: 'error', error: { name: 'PaymentConfirmError', code: 'payment_confirmation_failed', message: 'Payment confirmation could not be completed.' } })
    expect(result.current.status).toBe('error')
    expect(result.current.error?.message).not.toContain('private')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('owns the entire rejected single-flight chain and permits only a later deliberate attempt', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<PaymentConfirmResult>((_resolve, fail) => { reject = fail })
    const confirm = vi.fn<PaymentUiContextValue['confirm']>().mockReturnValueOnce(pending).mockResolvedValue({ kind: 'succeeded' })
    const { result } = renderHook(() => useConfirmPayment(), { wrapper: wrap({ ready: true, confirm, error: null }) })
    let first!: Promise<PaymentConfirmResult>, second!: Promise<PaymentConfirmResult>
    await act(async () => {
      first = result.current.confirm({ returnUrl: 'https://example.com/return' })
      second = result.current.confirm({ returnUrl: 'https://example.com/return' })
      expect(second).toBe(first)
      reject(new Error('sensitive socket failure'))
      await first
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(result.current.status).toBe('error')
    await act(async () => { expect(await result.current.confirm({ returnUrl: 'https://example.com/return' })).toEqual({ kind: 'succeeded' }) })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(result.current.status).toBe('succeeded')
    expect(result.current.error).toBeNull()
  })

  it('confirm identity is stable across re-renders', () => {
    const value: PaymentUiContextValue = { ready: true, confirm: async () => ({ kind: 'succeeded' }), error: null }
    const { result, rerender } = renderHook(() => useConfirmPayment(), { wrapper: wrap(value) })
    const first = result.current.confirm
    rerender()
    expect(result.current.confirm).toBe(first)
  })
})