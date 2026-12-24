import type { RatingAggregate } from '@openprim/commerce-reviews'
import { useCall, useList, useLoad, type List, type Loaded, type LoadOptions, type Page } from '@openprim/util/react'
import type { ReviewsClient, SubmitReviewWire } from './client.js'
import { reviveRatingAggregate, reviveReview, reviveReviewPage, type PublicReview } from './revive.js'

export interface ReviewListOptions extends LoadOptions<Page<PublicReview>> {
  /** How many come at once. Your server decides when you leave it out. */
  limit?: number
}

/** The reviews of a product, page by page. */
export function useReviewList(client: ReviewsClient, productId: string, { limit, initialData }: ReviewListOptions = {}): List<PublicReview> {
  return useList(async ({ cursor }) => reviveReviewPage(await client.listReviews(productId, { limit, cursor })), [productId, limit], { initialData })
}

/** How many stars a product has on average, and how many people gave them. */
export function useRatingAggregate(client: ReviewsClient, productId: string, options?: LoadOptions<RatingAggregate>): Loaded<RatingAggregate> {
  return useLoad(async () => reviveRatingAggregate(await client.getRatingAggregate(productId)), [productId], options)
}

/** Sends a review. `submit` gives back what your server saved. When it fails, it throws, and `error` says why. */
export function useSubmitReview(client: ReviewsClient): { submit(input: SubmitReviewWire): Promise<PublicReview>; pending: boolean; error: Error | null } {
  const { run: submit, pending, error } = useCall(async (input: SubmitReviewWire) => reviveReview(await client.submitReview(input)))
  return { submit, pending, error }
}
