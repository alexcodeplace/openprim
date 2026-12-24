---
"@openprim/commerce-cart": patch
"@openprim/commerce-catalog": patch
"@openprim/commerce-checkout": patch
"@openprim/commerce-fulfillment": patch
"@openprim/commerce-inventory": patch
"@openprim/commerce-marketplace": patch
"@openprim/commerce-orders": patch
"@openprim/commerce-promotions": patch
"@openprim/commerce-reviews": patch
"@openprim/inventory": patch
"@openprim/invoicing": patch
"@openprim/ledger": patch
"@openprim/metering": patch
"@openprim/uploads": patch
---

Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
