---
"@openprim/billing": patch
"@openprim/commerce-checkout": patch
---

Use PayPal with `@openprim/commerce-checkout`. The PayPal adapter accepts the charge keys that checkout makes, and the checkout README has the complete flow: approval, capture, delivery, refunds and orders that nobody pays. It also shows how to record a `/purchase` that's paid with PayPal: as `unknown` until the money is there. When you record it as `pending`, `recordPurchaseOutcome` tells you so. A charge key with more than the 108 characters that PayPal takes gets a clear error before the request.
