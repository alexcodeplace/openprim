---
"@openprim/ui-primitives": minor
---

`QueryBoundary` takes what `useLoad`, `useList` and the list hooks of our packages give back, beside `useQuery` of TanStack Query: `<QueryBoundary query={orders} title="Orders">{(items) => …}</QueryBoundary>`. A list with a next page gets the button "Show more". `skeleton` can be left out, `empty` is for a list without items, and `texts` has the words for another language.

| Before | After |
|---|---|
| `staleErrorFallback={…}` | gone. The error stands below the old data, with "Try again" |
| the button "Retry", and the headline "Something went wrong" | "Try again", and "Orders couldn't load" with `title="Orders"`. Your own: `texts={{ retry: 'Retry', failed: 'Something went wrong' }}` |
| the error takes the focus | the focus stays where somebody works. It comes back to the region only when the button that had it is gone |
