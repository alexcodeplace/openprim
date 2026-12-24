import { useMutation, useQueryClient, type DefaultError } from '@tanstack/react-query'
import { createOptimisticMutation, type OptimisticMutationOptions } from './optimistic-options'

export type { OptimisticMutationContext, OptimisticMutationOptions } from './optimistic-options'

/** Shows a change at once, and takes it back when the server refuses. What it gives back is what `useMutation` gives back. */
export function useOptimisticMutation<TData, TError = DefaultError, TVariables = void, TQueryData = unknown>(
  options: OptimisticMutationOptions<TData, TError, TVariables, TQueryData>,
) {
  return useMutation(createOptimisticMutation(useQueryClient(), options))
}
