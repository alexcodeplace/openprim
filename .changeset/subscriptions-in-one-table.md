---
"@openprim/billing": minor
---

Subscriptions through Stripe, and one store for the ones of Stripe and PayPal:

```ts
const subscriptions = dbSubscriptions(db, {
  provider: stripeSubscriptions(secretKey, { plans: { pro: 'price_…' } }), // or paypalSubscriptions(paypal, { plans: { pro: 'P-…' } })
  ledger,
  onChange: (tx, { owner, plan, active, activeUntil }) => plans.setPlan(tx, owner, active ? plan : null, { until: activeUntil }),
})
const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', returnUrl, cancelUrl })
```

- The buyer can start with a trial and a number of seats, change the plan, cancel and take that back, change the card, and pay an open invoice.
- One subscription for each owner, also with two clicks at once. `onChange` runs once for each real change, in the transaction that saves it, and also gets what the owner had before.
- `cancel` says whether it canceled anything, and `alsoSave` saves an entry in your log together with it.
- Webhook events can come twice, late and in any order: the state always comes from the provider. `subscriptions.check()` in a timer finds what a lost one missed.
- A late payment has days of grace. A refund of everything that was paid for the period ends the plan and the subscription, and a part changes nothing. Each payment and refund is booked in your ledger once.
- `subscriptions.adopt` takes over a subscription that your app started itself. The README says how to move from a table of your own.

It is in `@openprim/billing/subscriptions`, with `/stripe` and `/paypal` next to it, and has two tables of its own: `billing_subscriptions` and `billing_subscription_owners`. If you don't use it, you need no migration.

`paypal.createSubscription` takes `quantity` and `startAt` now, `paypal.reviseSubscription` takes `quantity`, and `paypal.getSubscription` also says how often the plan is paid, in `cycles`.
