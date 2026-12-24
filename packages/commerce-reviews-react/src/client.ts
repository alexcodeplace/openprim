export interface ReviewListOpts {
  cursor?: string
  limit?: number
}

export interface SubmitReviewWire {
  productId: string
  purchaseId: string
  rating: number
  body?: string | null
}

/** Your routes, as the hooks call them. Each gives back the JSON as it is: the hooks check it and turn the dates into `Date`. */
export interface ReviewsClient {
  /** A page of reviews, `{ items, nextCursor }`. */
  listReviews(productId: string, opts?: ReviewListOpts): Promise<unknown>
  getRatingAggregate(productId: string): Promise<unknown>
  /** Your route reads the user from the session. */
  submitReview(input: SubmitReviewWire): Promise<unknown>
}
