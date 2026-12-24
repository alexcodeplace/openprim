# @openprim/commerce-reviews

Ratings and reviews from people who bought the product, with moderation and seller replies.

More on the package page: [openprim.net/packages/commerce-reviews](https://openprim.net/packages/commerce-reviews)

```sh
npm install @openprim/commerce-reviews @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import {
  getRatingAggregate, listReviews, moderateReview, pushReviewsSchema, reviewsSchema, submitReview,
} from '@openprim/commerce-reviews'
import { pglite } from '@openprim/db/pglite'

const db = pglite(reviewsSchema)
await pushReviewsSchema(db)

const productId = '11111111-1111-4111-8111-111111111111'
const review = await submitReview(
  db,
  {
    productId,
    userId: '22222222-2222-4222-8222-222222222222',
    purchaseId: '33333333-3333-4333-8333-333333333333',
    vendorId: null,
    rating: 5,
    body: 'Fits well.',
  },
  // Look the purchase up in your own orders.
  { verifiedPurchase: { hasPurchased: async (userId, product, purchaseId) => Boolean(userId && product && purchaseId) } },
)

await moderateReview(db, review.id, 'approve')
const { items } = await listReviews(db, productId, { audience: 'public' })
const { avg, count } = await getRatingAggregate(db, productId)
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

Connect `hasPurchased` to your orders. When it returns false, `submitReview` throws `NotPurchasedError`. Check that someone's allowed to moderate or reply before you call `moderateReview` or `replyToReview`. All IDs are UUIDs.
