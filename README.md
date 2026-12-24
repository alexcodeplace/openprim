# OpenPrim

[OpenPrim](https://openprim.net) is a set of open-source TypeScript packages for auth, billing, orders, file uploads and more. Install the ones you need from npm.

[openprim.net](https://openprim.net) | [All packages](https://openprim.net/packages) | [Using it with an AI agent](https://openprim.net/agents) | [npm](https://www.npmjs.com/org/openprim)

## Quickstart

Send an email with Resend:

```sh
npm install @openprim/mail
```

```ts
import { createMail } from '@openprim/mail'
import { makeResendAdapter } from '@openprim/mail/resend'

const mail = createMail(
  makeResendAdapter({ apiKey: process.env.RESEND_API_KEY! }),
)

await mail.send({
  from: 'shop@example.com',
  to: 'customer@example.com',
  subject: 'Your receipt',
  text: 'Thanks for your order!',
})
```

If you move to Postmark a year later, you change the adapter and every `mail.send()` in your app carries on as before.

Refund an order:

```sh
npm install @openprim/commerce-orders
```

```ts
import { executeRefund } from '@openprim/commerce-orders/returns'

// Order total: 100.00. Refund 60.00.
const lines = [{ orderLineId, qty: 1, amount: 6000n }]

await executeRefund(db, actor, orderId, lines, refund)
// done

// same call again
await executeRefund(db, actor, orderId, lines, refund)
// RefundExceedsPaidError: requested 6000, already refunded 6000, paid 10000
```

`refund` is your function that calls the payment provider, and `actor` is the signed-in user. The second refund fails before your provider is called.

## Packages

<!-- packages:start, written by pnpm gen:registry -->

### Accounts and access

- [@openprim/audit](https://openprim.net/packages/audit): An append-only audit log of who did what.
- [@openprim/auth](https://openprim.net/packages/auth): Authentication: sign-in, sessions, API keys and OAuth. Use the built-in engine or plug in Better Auth.
- [@openprim/auth-react](https://openprim.net/packages/auth-react): React hooks for sign-in, sign-up and password reset, plus role and permission checks.
- [@openprim/entitlements](https://openprim.net/packages/entitlements): Entitlements for your plans: who's on which plan, until when, and what it includes.
- [@openprim/tenancy](https://openprim.net/packages/tenancy): Teams, members, roles and permissions for multi-tenant apps.

### Money

- [@openprim/affiliate](https://openprim.net/packages/affiliate): Referral links, commissions, fraud checks and payouts for a partner program.
- [@openprim/affiliate-react](https://openprim.net/packages/affiliate-react): React hooks for a partner dashboard: links, earnings and payout requests.
- [@openprim/billing](https://openprim.net/packages/billing): Take payments with Stripe, PayPal or Morning, and refund them through Stripe or PayPal.
- [@openprim/billing-react](https://openprim.net/packages/billing-react): Stripe's payment form for React, with hooks to confirm the payment.
- [@openprim/invoicing](https://openprim.net/packages/invoicing): Send invoices through Morning or your own provider, without issuing the same one twice.
- [@openprim/ledger](https://openprim.net/packages/ledger): A ledger that tracks balances in any currency, with a full history and checks against overspending.
- [@openprim/metering](https://openprim.net/packages/metering): Usage metering and limits: counts what each customer uses and stops it at the plan's limit.
- [@openprim/tax](https://openprim.net/packages/tax): Sales tax and VAT for a checkout: your own rates by country, state and category, or Stripe Tax.

### Commerce

- [@openprim/commerce-cart](https://openprim.net/packages/commerce-cart): A shopping cart saved to your database, for guests and signed-in customers.
- [@openprim/commerce-cart-react](https://openprim.net/packages/commerce-cart-react): A cart provider and hooks for React.
- [@openprim/commerce-catalog](https://openprim.net/packages/commerce-catalog): Products, variants, categories and prices in any currency.
- [@openprim/commerce-catalog-react](https://openprim.net/packages/commerce-catalog-react): React hooks for product pages and lists.
- [@openprim/commerce-checkout](https://openprim.net/packages/commerce-checkout): Turns a cart into a paid order, and finds payments that got stuck.
- [@openprim/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react): React hooks for starting and confirming checkout.
- [@openprim/commerce-fulfillment](https://openprim.net/packages/commerce-fulfillment): Digital access, vouchers and shipping. Connect your own carrier.
- [@openprim/commerce-inventory](https://openprim.net/packages/commerce-inventory): Inventory for your store: reserves stock during checkout so you don't sell the same item twice.
- [@openprim/commerce-marketplace](https://openprim.net/packages/commerce-marketplace): Seller sign-up, listings, commission and payouts.
- [@openprim/commerce-marketplace-react](https://openprim.net/packages/commerce-marketplace-react): React hooks for a seller dashboard: products, orders and earnings.
- [@openprim/commerce-orders](https://openprim.net/packages/commerce-orders): Orders with statuses, payments, returns, and full or partial refunds.
- [@openprim/commerce-orders-react](https://openprim.net/packages/commerce-orders-react): React hooks for order lists and order pages.
- [@openprim/commerce-promotions](https://openprim.net/packages/commerce-promotions): Discount codes: percentage, fixed amount or buy one get one, with usage limits.
- [@openprim/commerce-reviews](https://openprim.net/packages/commerce-reviews): Ratings and reviews from people who bought the product, with moderation and seller replies.
- [@openprim/commerce-reviews-react](https://openprim.net/packages/commerce-reviews-react): React hooks to show and collect reviews.
- [@openprim/inventory](https://openprim.net/packages/inventory): Stock across several locations: receipts, transfers, counts and cost of goods.

### Content and language

- [@openprim/comments](https://openprim.net/packages/comments): Threaded comments with moderation and optional AI spam filtering.
- [@openprim/content](https://openprim.net/packages/content): Posts and pages with drafts, scheduling, revision history and feeds.
- [@openprim/content-react](https://openprim.net/packages/content-react): A content editor for React with autosave, plus a consent banner.
- [@openprim/fields](https://openprim.net/packages/fields): Add custom fields and content blocks to any record, and filter records by field.
- [@openprim/fields-react](https://openprim.net/packages/fields-react): React editors for custom fields and content blocks.
- [@openprim/forms](https://openprim.net/packages/forms): Define a form, validate it, block spam and store the submissions.
- [@openprim/forms-react](https://openprim.net/packages/forms-react): Show a form and its submissions in React.
- [@openprim/i18n](https://openprim.net/packages/i18n): Translations, plurals, number formats, right-to-left text and locale URLs.
- [@openprim/i18n-content](https://openprim.net/packages/i18n-content): Translate your own records field by field, and see which translations are out of date.
- [@openprim/i18n-react](https://openprim.net/packages/i18n-react): Translations and text direction in your React components.
- [@openprim/i18n-translator](https://openprim.net/packages/i18n-translator): Translates your content with AI and keeps track of what needs redoing.
- [@openprim/menus](https://openprim.net/packages/menus): Navigation menus you can nest and reorder.
- [@openprim/menus-react](https://openprim.net/packages/menus-react): A menu editor for React.
- [@openprim/seo](https://openprim.net/packages/seo): Sitemaps, robots.txt, canonical URLs, hreflang and structured data.

### Messages and support

- [@openprim/helpdesk](https://openprim.net/packages/helpdesk): Helpdesk conversations with status history, attachments and response deadlines.
- [@openprim/mail](https://openprim.net/packages/mail): Send transactional email through Resend, Amazon SES, Postmark, Brevo or SendGrid.
- [@openprim/marketing](https://openprim.net/packages/marketing): Contact lists and campaigns that check consent and unsubscribes before anything is sent.
- [@openprim/notifications](https://openprim.net/packages/notifications): Reach people by email, web push or in-app inbox, whichever they've chosen.
- [@openprim/notifications-react](https://openprim.net/packages/notifications-react): A notification bell and list for React.

### Foundations

- [@openprim/ai](https://openprim.net/packages/ai): One API for generating text with different AI providers, plus structured evaluation.
- [@openprim/cache](https://openprim.net/packages/cache): A typed cache for memory, Redis or Cloudflare KV.
- [@openprim/db](https://openprim.net/packages/db): One typed database client for Postgres and Cloudflare D1, built on Drizzle.
- [@openprim/jobs](https://openprim.net/packages/jobs): Background jobs with retries, on Postgres or Cloudflare Queues.
- [@openprim/realtime](https://openprim.net/packages/realtime): WebSockets that reconnect on their own, with typed events and helpers for Cloudflare Workers.
- [@openprim/realtime-react](https://openprim.net/packages/realtime-react): React hooks for live events and who's online.
- [@openprim/record-store](https://openprim.net/packages/record-store): Append-only records you can page through, in memory, Postgres or D1.
- [@openprim/search](https://openprim.net/packages/search): One search across everything in your app, with results grouped by type.
- [@openprim/uploads](https://openprim.net/packages/uploads): File uploads: checks what a file really is, then stores it in S3, R2, Vercel Blob or Postgres.
- [@openprim/uploads-react](https://openprim.net/packages/uploads-react): Upload hooks and a media library for React.
- [@openprim/util](https://openprim.net/packages/util): Small helpers for tokens, secrets, CSRF, health checks, logging and config.

### Interface

- [@openprim/perf-react](https://openprim.net/packages/perf-react): Measures Core Web Vitals in your React app.
- [@openprim/query-react](https://openprim.net/packages/query-react): TanStack Query helpers for prefetching, optimistic updates and saved caches.
- [@openprim/ui-astryx](https://openprim.net/packages/ui-astryx): The Astryx component library for OpenPrim apps, with its layers in place in older browsers.
- [@openprim/ui-editor](https://openprim.net/packages/ui-editor): A rich text editor for React, built on Tiptap.
- [@openprim/ui-primitives](https://openprim.net/packages/ui-primitives): Accessible React components you can theme, from buttons to data tables.
- [@openprim/ui-tokens](https://openprim.net/packages/ui-tokens): Colors, corners, shadows and type for your whole app, as CSS variables.

<!-- packages:end -->

## Using it with an AI agent

Point your agent at [openprim.net/llms.txt](https://openprim.net/llms.txt). It lists every package with a link to a plain-text page. The [AI agents page](https://openprim.net/agents) has a prompt to copy. In this repository, [docs/registry.json](docs/registry.json) has every package with its import paths.

## Development

Use the Node.js version in `.nvmrc` and the pnpm version in `package.json`. In a source archive, run `git init` first.

```sh
pnpm install --frozen-lockfile
pnpm --filter @openprim/consumer-tests exec playwright install chromium
pnpm gate
```

[Consuming packages](docs/consuming-packages.md) covers building from source, and [CONTRIBUTING.md](CONTRIBUTING.md) covers changes and releases.

## License

[Apache 2.0](LICENSE)
