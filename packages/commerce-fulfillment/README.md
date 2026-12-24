# Commerce fulfillment

What happens after an order is paid: parcels with tracking numbers, downloads, and vouchers with a signed code. It works with the orders of `@openprim/commerce-orders` in your Postgres, and you connect your own carrier.

More on the package page: [openprim.net/packages/commerce-fulfillment](https://openprim.net/packages/commerce-fulfillment)

```sh
npm install @openprim/commerce-fulfillment @openprim/commerce-orders @openprim/db drizzle-orm
```

## Marking parcels as sent

`fulfillOrder` prepares a parcel for each physical line. When it leaves, say so:

```ts
import { markSent } from '@openprim/commerce-fulfillment'

// `user` is what your sign-in returns, with the permission `orders.manage`.
const { sent, everythingSent } = await db.transaction((tx) =>
  markSent(tx, user, { orderId, lineIds: [mugs], trackingNumber: '00340434161094000001', carrierName: 'DHL' }),
)
if (sent.length > 0) await mailTrackingNumbers(sent)
```

- `sent` has the parcels that left with this call, so nobody gets the same tracking number twice. `shipments` also has those of the
  request that left before.
- Without `lineIds` it sends everything that is still waiting. Lines that were refunded, or are being refunded, are left out. If
  you name such a line, it throws `SHIPMENT_NOT_PAID`. A parcel with several lines goes out as long as one of them is still owed.
- A vendor can send their own lines without that permission: `{ ...user, vendorId }`. Take the vendor from the session.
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

`shipment.sent_at` says when a parcel left. Carrier webhooks, `trackShipment` and the calls for manual delivery of the marketplace package fill it too, but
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

## Vouchers

`fulfillOrder` makes one voucher for each unit of a line with `kind: 'voucher'`. Say how long they are good, and sign a code for the QR code
that the buyer shows:

```ts
import { createVoucherCodes, redeemVoucher, type FulfillmentPorts } from '@openprim/commerce-fulfillment'

const inThreeMonths: FulfillmentPorts['voucherExpiresAt'] = () => new Date(Date.now() + 90 * 24 * 60 * 60_000)
await fulfillOrder({ db, storage, notify, resolveBlobKey, resolveShippingAddress, voucherExpiresAt: inThreeMonths }, order)

const codes = createVoucherCodes(env.VOUCHER_SECRET) // openssl rand -hex 32

// The page of the buyer. Check first that the voucher is theirs.
const qr = await codes.sign(voucherId, { validFor: '5m' })

// The till. The vendor comes from the session.
const voucherId = await codes.read(scanned)
await db.transaction((tx) => redeemVoucher(tx, { voucherId, scanningVendorId }))
```

- A voucher is used once, also when two tills scan it at the same moment. The second one gets `VoucherAlreadyRedeemedError`.
- On a screen, ask for a new code every few minutes, so that a photo of it is soon of no use. For paper or an email leave out `validFor`.
  Then the code works as long as the voucher.
- `codes.read` throws `VoucherCodeError` for a code that isn't yours (`VOUCHER_CODE_INVALID`) or is too old (`VOUCHER_CODE_EXPIRED`). The other
  answers are `VoucherExpiredError`, `VoucherWrongVendorError` and `VoucherRefundedError`.
- The end is saved when the vouchers are made. To move it, update `expires_at` in the table `voucher`.
- `notify` gets the IDs in `voucherIds`. An ID is no code: anybody who sees it could copy it, so show only what `codes.sign` returns.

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

## Shipping costs

`quoteShipping` from `@openprim/commerce-fulfillment/shipping` works out what shipping costs for the services that the buyer chose. You pass
the services of each seller, the subtotal after discounts, the country and the currency. Nothing of it is guessed. A quote says whether
its price has tax in it, and the tax is worked out with the rest of the order.

Parcels that the buyer confirms, and things they pick up themselves, belong to the purchases of
`@openprim/commerce-marketplace`. See `/manual` there.
