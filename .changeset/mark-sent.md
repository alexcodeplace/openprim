---
"@openprim/commerce-fulfillment": minor
---

`markSent` records that parcels left, with a tracking number and carrier if you have them. It works for administrators and for the vendor of the lines, refuses lines that were refunded, and changes nothing on a second click. `sent` in its result has the parcels that left with this call, for the mail to the buyer. With the last parcel a paid order becomes `fulfilled`. An order with a refund stays `partially_refunded`, and `everythingSent` tells you that it is complete.

**There is a new column, `shipment.sent_at`, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** Update the tables of commerce-orders in the same step. Carrier webhooks, `trackShipment` and the calls for manual delivery fill the column too. Parcels that left before have null there.
