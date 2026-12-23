# Commerce fulfillment

More on the package page: [openprim.net/packages/commerce-fulfillment](https://openprim.net/packages/commerce-fulfillment)

## Marking parcels as sent

`fulfillOrder` prepares a parcel for each physical line. When it leaves, say so:

```ts
const { sent, everythingSent } = await db.transaction((tx) =>
  markSent(tx, { isAdmin: true }, { orderId, lineIds: [mugs], trackingNumber: '00340434161094000001', carrierName: 'DHL' }),
)
if (sent.length > 0) await mailTrackingNumbers(sent)
```

- `sent` has the parcels that left with this call, so nobody gets the same tracking number twice. `shipments` also has those of the
  request that left before.
- Without `lineIds` it sends everything that is still waiting. Lines that were refunded, or are being refunded, are left out. If
  you name such a line, it throws `SHIPMENT_NOT_PAID`.
- A vendor, `{ vendorId }`, can send their own lines. Take the vendor from the session.
- A second click changes nothing, and `sent` is empty. Another tracking number for a parcel that has left is a
  `SHIPMENT_CONFLICT`.
- Errors are `ManualShipmentError`, see `isManualShipmentError`.

With the last parcel a `paid` order becomes `fulfilled`. Downloads and vouchers in it have to be delivered too. While a refund is
under way the order waits, because the item is owed again if the provider refuses it. Call `markSent` again then. **An order with a
refund stays `partially_refunded`**, so that you do not lose sight of the refund. `everythingSent` tells you that it is complete, and
so does this query:

```sql
SELECT order_id, bool_and(sent_at IS NOT NULL) AS everything_sent, max(sent_at) AS last_sent
FROM shipment WHERE status <> 'cancelled' GROUP BY order_id;
```

Lines that were refunded before they left keep a parcel without `sent_at`. A parcel whose delivery failed has left, so it counts as
sent. Look for those by `status = 'failed'`. Carrier webhooks, `trackShipment` and the calls for manual
delivery below set `sent_at` as well, but not the status of the order. `markSent` catches up on that when you call it. Parcels that
left before this version have no `sent_at`.

`sent_at` is a new column. Run `pushSchema` of commerce-orders and of this package, or your Drizzle migration, before you deploy.

## Configured shipping and manual delivery

`@openprim/commerce-fulfillment/shipping` exports `quoteShipping` for explicit service selections. Supply server-owned per-seller services, the already-discounted qualifying subtotal, destination and currency. No default country, currency or pickup method is inferred. Quotes carry priceMode; computing shipping tax remains the configured tax composition.

`@openprim/commerce-fulfillment/manual` exports the owned schema/migration plus `createManualShipment`, `getManualShipment`, `advanceManualShipment` and `issuePickupProof`. Register the module schema after the existing order/fulfillment schemas. Mutations require an authentic db transaction callback. The creator is an authorized paid-order composition, not a raw seller destination editor. Repeated identical operations recover their original state; a changed operation key payload fails.

Delivery goes through dispatch, reported delivery and actual buyer confirmation. Pickup requires a buyer-issued expiring one-use proof. Reported delivery alone does not release seller money. An approved settlement policy consumes the confirmed facts. A cancelled shipment does not implicitly refund money or release stock.

Seller-facing routes consume `commerce-marketplace/fulfillment` wrappers, which derive seller identity and do not use a buyer or forged administrator role to access another seller's parcel. Authentication, CSRF and provider bindings remain host-owned. No proof digest or original request is exposed in the public shipment view.
