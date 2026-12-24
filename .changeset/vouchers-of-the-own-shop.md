---
"@openprim/commerce-fulfillment": patch
---

`redeemVoucher` looks first if the voucher belongs to the shop that scans it. For a voucher of another shop the answer is always `VoucherWrongVendorError`, also when the voucher was used already or has ended.
