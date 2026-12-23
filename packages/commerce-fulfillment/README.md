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
  you name such a line, it throws `SHIPMENT_NOT_PAID`. A parcel with several lines goes out as long as one of them is still owed.
- A vendor, `{ vendorId }`, can send their own lines. Take the vendor from the session.
- A second click changes nothing, and `sent` is empty. Another tracking number for a parcel that has left is a
  `SHIPMENT_CONFLICT`.
- Errors are `ManualShipmentError`, see `isManualShipmentError`.

With the last parcel a `paid` order becomes `fulfilled`. Downloads and vouchers in it have to be delivered too. While a refund is
under way the order waits, because the item is owed again if the provider refuses it. Call `markSent` again then.

**An order with a refund stays `partially_refunded`**, so that you do not lose sight of the refund. `everythingSent` tells you that it is
complete. To look that up later, list the lines that have not left:

```sql
SELECT line.order_id, line.id AS line_id FROM order_line line
WHERE line.kind = 'physical' AND NOT EXISTS (
  SELECT 1 FROM shipment parcel
  WHERE parcel.order_id = line.order_id AND parcel.line_ids @> to_jsonb(line.id::text)
    AND parcel.status IN ('in_transit', 'delivered', 'failed', 'picked_up', 'confirmed'));
```

No row for an order means that every physical line has left. A line that was refunded before it left stays in the list, but nobody is
waiting for it: `lineRefundStates` of commerce-orders calls it `full`.

`shipment.sent_at` says when a parcel left. Carrier webhooks, `trackShipment` and the calls for manual delivery below fill it too, but
they do not change the status of the order. `markSent` catches up on that when you call it. A parcel whose delivery failed has left
as well: look for those by `status = 'failed'`. Parcels that left before this version have no `sent_at`.

`sent_at` is a new column. Run `pushSchema` of commerce-orders and of this package, or your Drizzle migration, before you deploy.

## Delivery messages

`fulfillOrder` calls your `notify` once for each digital line and once for each line of vouchers, also when several callers
deliver the order at the same time. Its second argument is the open transaction. Save the message with it, and let a worker send
it: the message is saved exactly when the delivery step is.

```ts
import { pgTable, jsonb, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { FulfillmentPorts } from '@openprim/commerce-fulfillment'

export const deliveryMessages = pgTable('delivery_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  message: jsonb('message').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
})

const notify: FulfillmentPorts['notify'] = async (message, tx) => {
  await tx.insert(deliveryMessages).values({ message })
}
```

Use `tx` for everything `notify` does in this database. A second connection from the same pool can wait for ever, because other
deliveries hold theirs until they get one, too.

When `notify` throws, nothing is saved, and the next `fulfillOrder` for that order calls it again. If you send from `notify` itself,
keep it quick. The server can stop after the message went out and before it's saved, and then it goes out again. When once is a
must, send it with a key that stays the same, such as `grantId` or `lineId`.

## Vouchers and downloads after a refund

A refund ends the voucher or the download it was for. `redeemVoucher` throws `VoucherRefundedError`, and `issueDownloadToken`
throws `DownloadRefundedError`:

```ts
try {
  await db.transaction((tx) => redeemVoucher(tx, { voucherId, scanningVendorId }))
} catch (error) {
  if (!isVoucherRefundedError(error)) throw error
  return error.pending ? 'This voucher is being refunded.' : 'This voucher was refunded.'
}
```

- When one of three vouchers was refunded, any two of them can still be used.
- One that you issued with a line or item ID of your own ends when the whole order was refunded.
- A small compensation ends nothing. A unit counts as refunded when at least nine tenths of what the buyer paid for it went back.
  Save `paidMinor` with your orders, so that this is exact when an order has a discount and several lines.
- `pending` means that the refund is under way. If the payment provider refuses it, the voucher or download works again.
- A download that was bought twice in an order works until both are refunded. A link from before the refund works for up to an hour.
- **Your buyers may keep what they have?** Pass `allowRefunded: true`: in the second argument of `redeemVoucher`, or as
  `{ allowRefunded: true }` in the last one of `issueDownloadToken`.

Both read the tables of commerce-orders. If you keep your orders somewhere else, pass `allowRefunded: true` and check it yourself.

## Configured shipping and manual delivery

`@openprim/commerce-fulfillment/shipping` exports `quoteShipping` for explicit service selections. Supply server-owned per-seller services, the already-discounted qualifying subtotal, destination and currency. No default country, currency or pickup method is inferred. Quotes carry priceMode; computing shipping tax remains the configured tax composition.

`@openprim/commerce-fulfillment/manual` exports the owned schema/migration plus `createManualShipment`, `getManualShipment`, `advanceManualShipment` and `issuePickupProof`. Register the module schema after the existing order/fulfillment schemas. Mutations require an authentic db transaction callback. The creator is an authorized paid-order composition, not a raw seller destination editor. Repeated identical operations recover their original state; a changed operation key payload fails.

Delivery goes through dispatch, reported delivery and actual buyer confirmation. Pickup requires a buyer-issued expiring one-use proof. Reported delivery alone does not release seller money. An approved settlement policy consumes the confirmed facts. A cancelled shipment does not implicitly refund money or release stock.

Seller-facing routes consume `commerce-marketplace/fulfillment` wrappers, which derive seller identity and do not use a buyer or forged administrator role to access another seller's parcel. Authentication, CSRF and provider bindings remain host-owned. No proof digest or original request is exposed in the public shipment view.
