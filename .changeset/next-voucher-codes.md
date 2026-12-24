---
"@openprim/commerce-fulfillment": minor
---

Vouchers have a signed code and an end date.

```ts
const codes = createVoucherCodes(env.VOUCHER_SECRET) // openssl rand -hex 32
const qr = await codes.sign(voucherId, { validFor: '5m' })

const voucherId = await codes.read(scanned)
await db.transaction((tx) => redeemVoucher(tx, { voucherId, scanningVendorId }))
```

`codes.read` throws `VoucherCodeError` for a code that isn't yours or is too old. `redeemVoucher` refuses a voucher whose money went back, so you don't cancel vouchers after a refund yourself.

| Before | After |
| --- | --- |
| your own code to sign and check a QR code | `createVoucherCodes(secret)` with `sign` and `read` |
| `update voucher set expires_at = …` after `fulfillOrder` | `fulfillOrder({ …, voucherExpiresAt: (line, order) => date }, order)` |
| `update voucher set state = 'CANCELLED'` after a refund | not needed |
| the message `{ kind: 'voucher-issued', orderId, lineId, codes }` in `notify` | `{ kind: 'voucher-issued', orderId, lineId, voucherIds }` |

**Do you save the messages of `notify` in a table?** The ones that wait there during the update still have `codes`. Let your worker read `message.voucherIds ?? message.codes` until they are sent.

**Vouchers from before the update** work with the new codes: sign the ID of the voucher. They have no end unless you gave them one, and nothing in the table changes. Codes that your own code signed are not read by `createVoucherCodes`: if buyers have them on paper or in an email, keep your reader for these.
