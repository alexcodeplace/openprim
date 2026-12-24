---
"@openprim/billing": patch
---

`paypal` refuses `sandbox: true` at once when `apiBaseUrl` is the address of PayPal's live site. Leave one of the two out. Every other `apiBaseUrl` goes with `sandbox` as before.
