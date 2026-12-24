# @openprim/commerce-reviews-react

React hooks to show and collect reviews.

More on the package page: [openprim.net/packages/commerce-reviews-react](https://openprim.net/packages/commerce-reviews-react)

```sh
npm install @openprim/commerce-reviews-react @openprim/util react react-dom
```

```tsx
import { useReviewList, useSubmitReview, type ReviewsClient } from '@openprim/commerce-reviews-react'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/reviews')

/** Your routes. */
const reviews: ReviewsClient = {
  listReviews: (productId, { cursor } = {}) => api.get('', { query: { productId, cursor } }),
  getRatingAggregate: (productId) => api.get('/stars', { query: { productId } }),
  submitReview: (input) => api.post('', input),
}

export function Reviews({ productId }: { productId: string }) {
  const { items, error, hasMore, loadMore, loadingMore } = useReviewList(reviews, productId)
  return (
    <>
      {error && <p role="alert">{error.message}</p>}
      <ul>{items.map((review) => <li key={review.id}>{review.rating} of 5: {review.body}</li>)}</ul>
      {hasMore && <button disabled={loadingMore} onClick={() => loadMore()}>Show more</button>}
    </>
  )
}

export function RateButton({ productId, purchaseId }: { productId: string; purchaseId: string }) {
  const { submit, pending, error } = useSubmitReview(reviews)
  return (
    <>
      <button disabled={pending} onClick={() => submit({ productId, purchaseId, rating: 5 })}>
        Rate it 5 of 5
      </button>
      {error && <p role="alert">{error.message}</p>}
    </>
  )
}
```

`useRatingAggregate` has the stars. All of them take what your server has loaded already as `initialData`, so it is in the first HTML.

Have your routes return the JSON of `listReviews`, `getRatingAggregate` and `submitReview` of
[`@openprim/commerce-reviews`](https://www.npmjs.com/package/@openprim/commerce-reviews). The hooks check it and turn the dates back into `Date`
objects. In the submit route, read the user from the session.
