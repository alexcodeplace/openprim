---
"@openprim/commerce-fulfillment": minor
---

`fulfillOrder` sends each delivery message once, also when several callers deliver the order at the same time. `notify` gets the open transaction as its second argument, so your queue in the same database saves the message together with the step.

If your `notify` uses the database, do that with this transaction instead of your own pool: deliveries at the same time could otherwise wait for each other's connections for ever.
