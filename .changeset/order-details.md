---
"@openprim/commerce-orders": minor
"@openprim/commerce-orders-react": minor
---

Orders keep more of what the buyer saw. `getOrderById`, `listOrders` and `createOrder` return `createdAt` and `paidAt`, and each line has `title`, `paidMinor` and `taxMinor`. Give them to `createOrder` when you have them. Everything is optional, and old orders have null there.

**There are new columns, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** It changes no existing data.

- `createOrder` checks that the amounts of the lines and of shipping add up to the total and the tax, and refuses the order otherwise.
- `executeRefund` has an exact limit for lines with `paidMinor`. Other lines keep the limit they had.
- `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved with the order, for your invoices.
- `markFulfilled` moves a paid order to `fulfilled`. An order with a refund keeps its status.
- `commerce-orders-react` restores the new dates, names and amounts, and still works with a server that does not send them.
