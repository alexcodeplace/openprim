import type {
  DefaultError,
  InvalidateQueryFilters,
  QueryClient,
  QueryKey,
  UseMutationOptions,
} from '@tanstack/react-query'
import type { QueryBroadcaster } from './broadcast'

export interface OptimisticMutationContext<TQueryData> {
  snapshot: TQueryData | undefined
  /** The generated rollback restores only while its optimistic value is still cached. */
  rollback: () => void
}

export interface OptimisticMutationOptions<
  TData,
  TError = DefaultError,
  TVariables = void,
  TQueryData = unknown,
> {
  /** The query that shows the change. */
  queryKey: QueryKey
  mutationFn: (variables: TVariables) => Promise<TData>
  /** What the query shows at once. */
  apply: (current: TQueryData | undefined, variables: TVariables) => TQueryData | undefined
  /** Error and settled invalidation; false leaves revalidation to the host. */
  invalidate?: false | QueryKey | InvalidateQueryFilters
  broadcaster?: Pick<QueryBroadcaster, 'publishKeys'>
  onMutate?: (
    variables: TVariables,
  ) => Promise<void | OptimisticMutationContext<TQueryData>> | void | OptimisticMutationContext<TQueryData>
  onError?: (
    error: TError,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData> | undefined,
  ) => Promise<unknown> | unknown
  onSuccess?: (
    data: TData,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData>,
  ) => Promise<unknown> | unknown
  onSettled?: (
    data: TData | undefined,
    error: TError | null,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData> | undefined,
  ) => Promise<unknown> | unknown
}

type Mutation<
  TData,
  TError = DefaultError,
  TVariables = void,
  TQueryData = unknown,
> = Omit<
  UseMutationOptions<TData, TError, TVariables, OptimisticMutationContext<TQueryData>>,
  'mutationFn' | 'onMutate' | 'onError' | 'onSuccess' | 'onSettled'
> & {
  mutationFn: (variables: TVariables) => Promise<TData>
  onMutate: (variables: TVariables) => Promise<OptimisticMutationContext<TQueryData>>
  onError: (
    error: TError,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData> | undefined,
  ) => Promise<void>
  onSuccess: (
    data: TData,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData> | undefined,
  ) => Promise<void>
  onSettled: (
    data: TData | undefined,
    error: TError | null,
    variables: TVariables,
    context: OptimisticMutationContext<TQueryData> | undefined,
  ) => Promise<void>
}

function toInvalidateFilters(
  queryKey: QueryKey,
  invalidate: false | QueryKey | InvalidateQueryFilters | undefined,
): false | InvalidateQueryFilters {
  if (invalidate === false) return false
  if (!invalidate) return { queryKey }

  const filters: InvalidateQueryFilters = Array.isArray(invalidate)
    ? { queryKey: invalidate }
    : (invalidate as InvalidateQueryFilters)

  return filters
}

export function createOptimisticMutation<
  TData,
  TError = DefaultError,
  TVariables = void,
  TQueryData = unknown,
>(queryClient: QueryClient, {
  queryKey,
  mutationFn,
  apply,
  invalidate,
  broadcaster,
  onMutate,
  onError,
  onSuccess,
  onSettled,
}: OptimisticMutationOptions<TData, TError, TVariables, TQueryData>): UseMutationOptions<
  TData,
  TError,
  TVariables,
  OptimisticMutationContext<TQueryData>
> &
  Mutation<TData, TError, TVariables, TQueryData> {
  const revalidate = async (): Promise<void> => {
    const filters = toInvalidateFilters(queryKey, invalidate)
    if (filters !== false) {
      await queryClient.invalidateQueries(filters)
      broadcaster?.publishKeys([filters.queryKey ?? queryKey])
    }
  }

  return {
    mutationFn,
    async onMutate(variables) {
      await queryClient.cancelQueries({ queryKey })

      const snapshot = queryClient.getQueryData<TQueryData>(queryKey)
      const next = apply(snapshot, variables)

      queryClient.setQueryData(queryKey, next)
      // Structural sharing may store a different reference than `next`.
      const optimistic = queryClient.getQueryData<TQueryData>(queryKey)
      broadcaster?.publishKeys([queryKey])

      const context: OptimisticMutationContext<TQueryData> = {
        snapshot,
        rollback: () => {
          if (queryClient.getQueryData<TQueryData>(queryKey) !== optimistic) return

          if (snapshot === undefined) {
            queryClient.removeQueries({ queryKey, exact: true })
          } else {
            queryClient.setQueryData(queryKey, snapshot)
          }
          broadcaster?.publishKeys([queryKey])
        },
      }

      const extraContext = await onMutate?.(variables)
      return extraContext ?? context
    },
    async onError(error, variables, context) {
      context?.rollback()
      // Start reconciliation now without holding host error feedback behind a refetch.
      await Promise.all([
        revalidate(),
        Promise.resolve().then(() => onError?.(error, variables, context)),
      ])
    },
    async onSuccess(data, variables, context) {
      if (context) {
        await onSuccess?.(data, variables, context)
      }
    },
    async onSettled(data, error, variables, context) {
      await revalidate()
      await onSettled?.(data, error ?? null, variables, context)
    },
  }
}
