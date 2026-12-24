# Tax modules

It works out the VAT or sales tax of an order, line by line and with the delivery. Use your own rates by country, state and category, the built-in ones for Israel, Germany and France, or Stripe Tax.

More on the package page: [openprim.net/packages/tax](https://openprim.net/packages/tax)

```sh
npm install @openprim/tax
```

Nothing here is tax advice. The rates you type in are yours to check.

## Tax for a checkout

A checkout asks one function for tax: it gives the address, the lines and the delivery, and gets the tax of each line with the
evidence for it. Pick one of ours or write your own.

### Your own rates

```ts
import { calculateTax } from '@openprim/tax/calculator'
import { knownRates, ownRates } from '@openprim/tax/own-rates'

const calculator = ownRates([
  ...knownRates.DE,
  { country: 'NL', percent: 21 },
  { country: 'NL', category: 'food', percent: 9 },
  { country: 'US', state: 'NY', percent: '8.875' },
  { country: 'US', state: 'OR', collect: false, reason: 'no sales tax' },
  { country: 'CA', state: 'QC', name: 'GST', percent: 5 },
  { country: 'CA', state: 'QC', name: 'QST', percent: '9.975' },
])

const { lines, shipping } = await calculateTax(calculator, {
  currency: 'EUR', priceMode: 'inclusive', date: '2026-12-23',
  shipTo: { country: 'NL' },
  lines: [{ id: 'cheese', amountMinor: 1090n, qty: 2, taxCategory: 'food' }],
  shipping: { amountMinor: 545n },
})
lines[0].taxMinor // 90n
```

- The rates of a state replace the ones of its country. Taxes with different names add up.
- `from: '2025-07-01'` is the first day a rate holds. The newest one that has begun counts.
- A country, state or category that no rate names is an error, never a silent zero. Where you collect nothing, write
  `collect: false` and why.
- Tax is rounded per line. Delivery takes the rates of the goods, by their value. A rule with the category `shipping` changes that.
- `knownRates` has Israel, Germany and France. A tax on top of another tax, and rates by city or ZIP code, are not covered.

### Stripe Tax

```ts
import { calculateTax, splitRefund } from '@openprim/tax/calculator'
import { stripeTax } from '@openprim/tax/stripe'

const tax = stripeTax({ secretKey: process.env.STRIPE_SECRET_KEY!, taxCodes: { books: 'txcd_35010000' } })

const result = await calculateTax(tax.calculate, request)
// after the payment, whoever took it
const { transactionRef } = await tax.record({ calculationRef: result.calculationRef!, orderRef: orderId })
// after a refund
await tax.reverse({ transactionRef, refundRef: refundId, lines: [{ id: 'cheese', ...splitRefund(line, 0n, 545n) }] })
```

It calls Stripe's Tax API directly, so it needs a Stripe account with your registrations and no other package. Save
`calculationRef`, `transactionRef` and the evidence with the order. The evidence can go into a JSON column as it is. Repeating `record` or `reverse` never counts twice.

**Where you have no registration, Stripe answers zero.** The evidence of the line then has the reason `not_collecting`. Look for
it before you go live.

### Your own function

Any function that takes a `TaxRequest` and returns a `TaxResult` fits, for TaxJar, Avalara or a fixed answer. Call it through
`calculateTax`: it checks that every line has an answer, that the amounts add up and that a zero has a reason.

### Errors

`isTaxCalculationError(error)` tells them from others. Only `TAX_UNAVAILABLE` has `retryable: true`. Do not guess the tax then: let
the buyer try again.

| Code | What happened |
|---|---|
| `TAX_NOT_CONFIGURED` | No rate for this country, state or date |
| `TAX_ADDRESS_INVALID` | The state is missing, or Stripe cannot place the address |
| `TAX_CATEGORY_UNKNOWN` | No rate or tax code names this category |
| `TAX_UNAVAILABLE` | The provider did not answer, or not in a way that adds up |
| `TAX_PROVIDER_REJECTED` | Stripe refused, for example a wrong key or tax code |
| `TAX_INVALID_INPUT` | The request is wrong |
| `TAX_INVALID_RESULT` | The answer is wrong, or has no tax and no reason |

### Refunds

`splitRefund(line, refundedBefore, amount)` from `@openprim/tax/calculator` splits a refund into price and tax with the numbers of
the sale. Refunds in parts add up to exactly the tax of the sale.

## Configured discounted line pricing

`@openprim/tax/line-pricing` exports `priceTaxedLines`, explicit evidence/input/output
types and the structural `isTaxPricingError` guard. Each input supplies currency, entered
unit price, quantity, inclusive/exclusive mode, actual line discount and a selected rate
with jurisdiction/rule reference. There is no country, rate or exemption default.

The operation uses the existing VAT rounding primitives and at most two quantity groups
for an uneven minor-unit discount. It preserves original unit-net rounding, returns charged
net/tax, net discount, total and real gross savings, and never expands a billion-quantity
line into unit objects. All input/output and aggregate amounts are bounded bigint minor
units. A line can represent a product or a separately identified delivery service; the
caller keeps those categories distinct in the order snapshot.

A discount is not a store-credit payment. Tax selection, actual legal date, exemption,
marketplace liability and cross-border support remain the responsibility of the configured
market/provider integration. The pure function's evidence identifies that selection but
does not verify a country's current requirements. Persist its result and source references
on the authoritative checkout/order rather than repricing an already paid transaction.
