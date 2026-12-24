---
"@openprim/billing": patch
---

`paypal` refuses `sandbox` and `apiBaseUrl` at once when one of them says test site and the other one live. Leave one of the two out. An address of your own still goes with both.
