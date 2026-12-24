import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  type InvalidateQueryFilters,
  type QueryKey,
} from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useOptimisticMutation } from './optimistic'
import { createOptimisticMutation, type OptimisticMutationOptions } from './optimistic-options'

const queryKey = ['items'] as const
let queryClient: QueryClient

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function options(
  overrides: Partial<OptimisticMutationOptions<void, Error, string, string[]>> = {},
) {
  return createOptimisticMutation<void, Error, string, string[]>(queryClient, {
    queryKey,
    mutationFn: async () => undefined,
    apply: (current = [], item) => [...current, item],
    ...overrides,
  })
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  vi.restoreAllMocks()
})

describe('createOptimisticMutation', () => {
  it('preserves direct one-argument mutation function calls', async () => {
    const mutationFn = vi.fn(async (_item: string) => undefined)
    const mutation = options({ mutationFn })
    const result: Promise<void> = mutation.mutationFn('b')

    await result
    expect(mutationFn).toHaveBeenCalledWith('b')
  })

  it('cancels queries before snapshot/apply and preserves the mutation function', async () => {
    const canceled = deferred<void>()
    const cancelQueries = vi.spyOn(queryClient, 'cancelQueries').mockReturnValue(canceled.promise)
    const mutationFn = vi.fn(async (_item: string) => undefined)
    const apply = vi.fn((current: string[] = [], item: string) => [...current, item])
    const onMutate = vi.fn()
    const mutation = options({ mutationFn, apply, onMutate })
    queryClient.setQueryData(queryKey, ['a'])

    const pending = mutation.onMutate('b')
    expect(cancelQueries).toHaveBeenCalledWith({ queryKey })
    expect(apply).not.toHaveBeenCalled()
    expect(onMutate).not.toHaveBeenCalled()
    expect(mutation.mutationFn).toBe(mutationFn)

    queryClient.setQueryData(queryKey, ['latest'])
    canceled.resolve(undefined)
    const context = await pending
    expect(context.snapshot).toEqual(['latest'])
    expect(apply).toHaveBeenCalledWith(['latest'], 'b')
    expect(queryClient.getQueryData(queryKey)).toEqual(['latest', 'b'])
    expect(onMutate).toHaveBeenCalledWith('b')
  })

  it('rolls back before host error feedback and keeps final settled invalidation', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    const publishKeys = vi.fn()
    const error = new Error('failed')
    const onError = vi.fn(() => {
      expect(queryClient.getQueryData(queryKey)).toEqual(['a'])
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
    })
    const onSettled = vi.fn()
    const mutation = options({ broadcaster: { publishKeys }, onError, onSettled })
    const context = await mutation.onMutate('b')

    await mutation.onError(error, 'b', context)
    expect(onError).toHaveBeenCalledWith(error, 'b', context)
    expect(invalidateQueries).toHaveBeenCalledTimes(1)
    expect(publishKeys.mock.calls).toEqual([[[queryKey]], [[queryKey]], [[queryKey]]])

    await mutation.onSettled(undefined, error, 'b', context)
    expect(invalidateQueries).toHaveBeenCalledTimes(2)
    expect(onSettled).toHaveBeenCalledWith(undefined, error, 'b', context)
  })

  it('captures the stored reference after TanStack structural sharing', async () => {
    const initial = { stable: { id: 'a' }, items: ['a'] }
    const proposed = { stable: { id: 'a' }, items: ['a', 'b'] }
    queryClient.setQueryData(queryKey, initial)
    const mutation = createOptimisticMutation<void, Error, void, typeof initial>(queryClient, {
      queryKey,
      mutationFn: async () => undefined,
      apply: () => proposed,
    })

    const context = await mutation.onMutate(undefined)
    const stored = queryClient.getQueryData<typeof initial>(queryKey)
    expect(stored).toEqual(proposed)
    expect(stored).not.toBe(proposed)
    expect(stored?.stable).toBe(initial.stable)

    context.rollback()
    expect(queryClient.getQueryData(queryKey)).toEqual(initial)
  })

  it('removes an initially absent cache exactly and preserves child queries', async () => {
    const childKey = [...queryKey, 'detail']
    queryClient.setQueryData(childKey, ['child'])
    const removeQueries = vi.spyOn(queryClient, 'removeQueries')
    const context = await options().onMutate('b')
    expect(context.snapshot).toBeUndefined()
    expect(queryClient.getQueryData(queryKey)).toEqual(['b'])

    context.rollback()
    expect(removeQueries).toHaveBeenCalledWith({ queryKey, exact: true })
    expect(queryClient.getQueryState(queryKey)).toBeUndefined()
    expect(queryClient.getQueryData(childKey)).toEqual(['child'])
  })

  it.each([false, true])(
    'preserves a newer optimistic value when an older mutation fails (initial cache: %s)',
    async (hasInitialCache) => {
      if (hasInitialCache) queryClient.setQueryData(queryKey, ['a'])
      const publishKeys = vi.fn()
      const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
      const mutation = options({ broadcaster: { publishKeys } })
      const older = await mutation.onMutate('b')
      await mutation.onMutate('c')
      const latest = queryClient.getQueryData(queryKey)
      publishKeys.mockClear()

      await mutation.onError(new Error('older failed'), 'b', older)
      expect(queryClient.getQueryData(queryKey)).toBe(latest)
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
      // Only reconciliation broadcasts; the skipped rollback publishes nothing.
      expect(publishKeys.mock.calls).toEqual([[[queryKey]]])
    },
  )

  it('does not resurrect an entry removed after its optimistic write', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const context = await options().onMutate('b')
    queryClient.removeQueries({ queryKey, exact: true })

    context.rollback()
    expect(queryClient.getQueryState(queryKey)).toBeUndefined()
  })

  it('supports an undefined apply result without creating cache data', async () => {
    const mutation = options({ apply: () => undefined })
    const context = await mutation.onMutate('b')
    expect(context.snapshot).toBeUndefined()
    expect(queryClient.getQueryState(queryKey)).toBeUndefined()

    await mutation.onError(new Error('failed'), 'b', context)
    expect(queryClient.getQueryState(queryKey)).toBeUndefined()
  })

  it('starts reconciliation before slow error hooks without delaying feedback behind refetch', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const refetched = deferred<void>()
    const handled = deferred<void>()
    const events: string[] = []
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(() => {
      events.push('invalidate')
      return refetched.promise
    })
    const onError = vi.fn(() => {
      events.push('error')
      expect(queryClient.getQueryData(queryKey)).toEqual(['a'])
      return handled.promise
    })
    const mutation = options({ onError })
    const context = await mutation.onMutate('b')
    let finished = false

    const pending = mutation.onError(new Error('failed'), 'b', context).then(() => {
      finished = true
    })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
    await Promise.resolve()
    expect(events).toEqual(['invalidate', 'error'])
    expect(finished).toBe(false)

    handled.resolve(undefined)
    await Promise.resolve()
    expect(finished).toBe(false)
    refetched.resolve(undefined)
    await pending
    expect(finished).toBe(true)
  })

  it('invalidates and calls the error hook even when mutation context is missing', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const onError = vi.fn()
    const mutation = options({ onError })
    const error = new Error('onMutate failed')

    await mutation.onError(error, 'b', undefined)
    expect(queryClient.getQueryData(queryKey)).toEqual(['a'])
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true)
    expect(onError).toHaveBeenCalledWith(error, 'b', undefined)
  })

  it('honors invalidate:false in error and settled paths without disabling rollback', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    const mutation = options({ invalidate: false })
    const context = await mutation.onMutate('b')
    const error = new Error('failed')

    await mutation.onError(error, 'b', context)
    await mutation.onSettled(undefined, error, 'b', context)
    expect(queryClient.getQueryData(queryKey)).toEqual(['a'])
    expect(invalidateQueries).not.toHaveBeenCalled()
  })

  const alternateKey = ['summary'] as const
  const customFilters: InvalidateQueryFilters = {
    queryKey: alternateKey,
    exact: true,
    refetchType: 'none',
  }
  const predicateFilters: InvalidateQueryFilters = { predicate: () => true, refetchType: 'none' }
  const invalidationCases: Array<{
    name: string
    invalidate: QueryKey | InvalidateQueryFilters
    filters: InvalidateQueryFilters
    publishedKey: QueryKey
  }> = [
    {
      name: 'query key',
      invalidate: alternateKey,
      filters: { queryKey: alternateKey },
      publishedKey: alternateKey,
    },
    {
      name: 'filter object',
      invalidate: customFilters,
      filters: customFilters,
      publishedKey: alternateKey,
    },
    {
      name: 'predicate without a key',
      invalidate: predicateFilters,
      filters: predicateFilters,
      publishedKey: queryKey,
    },
  ]

  it.each(invalidationCases)(
    'honors custom $name invalidation and broadcasts its key',
    async ({ invalidate, filters, publishedKey }) => {
      const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
      const publishKeys = vi.fn()
      const mutation = options({ invalidate, broadcaster: { publishKeys } })
      const error = new Error('failed')

      await mutation.onError(error, 'b', undefined)
      await mutation.onSettled(undefined, error, 'b', undefined)
      expect(invalidateQueries.mock.calls).toEqual([[filters], [filters]])
      expect(publishKeys.mock.calls).toEqual([[[publishedKey]], [[publishedKey]]])
      if (!Array.isArray(invalidate)) {
        expect(invalidateQueries.mock.calls[0]?.[0]).toBe(invalidate)
      }
    },
  )

  it('starts host error feedback even if invalidation rejects', async () => {
    const failure = new Error('refetch failed')
    vi.spyOn(queryClient, 'invalidateQueries').mockRejectedValue(failure)
    const onError = vi.fn()
    const mutation = options({ onError })

    await expect(mutation.onError(new Error('mutation failed'), 'b', undefined)).rejects.toBe(failure)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('starts invalidation even if the host error callback throws', async () => {
    const failure = new Error('host callback failed')
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    const mutation = options({
      onError: () => {
        throw failure
      },
    })

    await expect(mutation.onError(new Error('mutation failed'), 'b', undefined)).rejects.toBe(failure)
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
  })

  it('preserves replacement contexts and host success/settled callbacks', async () => {
    const customContext = { snapshot: ['host'], rollback: vi.fn() }
    const onSuccess = vi.fn()
    const onSettled = vi.fn()
    const mutation = options({
      onMutate: async () => customContext,
      onSuccess,
      onSettled,
    })
    const context = await mutation.onMutate('b')
    expect(context).toBe(customContext)

    await mutation.onSuccess(undefined, 'b', undefined)
    expect(onSuccess).not.toHaveBeenCalled()
    await mutation.onSuccess(undefined, 'b', context)
    expect(onSuccess).toHaveBeenCalledWith(undefined, 'b', customContext)
    await mutation.onSettled(undefined, null, 'b', context)
    expect(onSettled).toHaveBeenCalledWith(undefined, null, 'b', customContext)
    await mutation.onError(new Error('failed'), 'b', context)
    expect(customContext.rollback).toHaveBeenCalledOnce()
  })

  it('retains newer success data through an older failure in real useMutation lifecycles', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const olderRequest = deferred<void>()
    const error = new Error('older failed')
    const mutation = options({
      mutationFn: (item) => item === 'b' ? olderRequest.promise : Promise.resolve(),
      onSuccess: (_data, item) => {
        if (item === 'c') queryClient.setQueryData(queryKey, ['a', 'c'])
      },
    })
    const hook = renderHook(() => useMutation(mutation), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: queryClient }, children),
    })
    let olderResult!: Promise<unknown>
    act(() => {
      olderResult = hook.result.current.mutateAsync('b').catch((failure: unknown) => failure)
    })
    await waitFor(() => expect(queryClient.getQueryData(queryKey)).toEqual(['a', 'b']))

    await act(async () => {
      await hook.result.current.mutateAsync('c')
    })
    const newerSuccess = queryClient.getQueryData(queryKey)
    expect(newerSuccess).toEqual(['a', 'c'])

    await act(async () => {
      olderRequest.reject(error)
      expect(await olderResult).toBe(error)
    })
    expect(queryClient.getQueryData(queryKey)).toBe(newerSuccess)
  })
})

describe('useOptimisticMutation', () => {
  it('shows the change at once, and takes it back when the server refuses', async () => {
    queryClient.setQueryData(queryKey, ['a'])
    const answer = deferred<void>()
    const { result } = renderHook(
      () => useOptimisticMutation({
        queryKey,
        mutationFn: (_item: string) => answer.promise,
        apply: (items: string[] = [], item) => [...items, item],
        invalidate: false,
      }),
      { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children) },
    )
    act(() => result.current.mutate('b'))
    await waitFor(() => expect(queryClient.getQueryData(queryKey)).toEqual(['a', 'b']))
    await act(async () => answer.reject(new Error('refused')))
    await waitFor(() => expect(result.current.error?.message).toBe('refused'))
    expect(queryClient.getQueryData(queryKey)).toEqual(['a'])
  })
})
