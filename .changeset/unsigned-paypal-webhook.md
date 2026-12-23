---
"@openprim/billing": patch
---

`ingestWebhook` answers a PayPal webhook with a wrong or missing signature with 400, as it does for Stripe and Morning. It was 500, which looked like a fault in your app.
