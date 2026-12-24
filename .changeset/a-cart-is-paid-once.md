---
"@openprim/commerce-checkout": patch
---

With `onePerCart`, a cart is paid once, also when the first payment is through before the second tab asks. Your tables stay as they are.

- **A request that got a `PaymentUnclearError`** and comes again with the same `idempotencyKey` gets the first order when that one was paid meanwhile, also if the cart is empty by then. Before, it could start a second payment.
- **For a minute after a payment,** a new request with the same goods in the same cart gets the paid order. Another tab can have loaded the cart just before. Before, it started a second payment, and a provider that takes the money at once, such as from a saved card, took it twice.
- **A buyer who wants the same goods again within that minute** gets the paid order, too, and no money is taken. After the minute it is a new purchase. It is one at once when the lines have IDs that begin with the time (UUID version 7) and are newer than the payment.
- **Do you look into `checkout_request` yourself,** for example to give back what you reserved? A row can now have an empty `order_id`: that request had to wait for the first order and has none of its own. Look at `order_id`, and not only whether there is a row.
- **How long a payment has been starting** is now counted by the clock of the database alone. A server whose clock was more than a minute ahead ended the order of a payment that was still starting.
