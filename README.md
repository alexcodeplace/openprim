# OpenPrim

[OpenPrim](https://openprim.net) is a set of open-source TypeScript packages for auth, billing, orders, file uploads and more. Install the ones you need from npm.

[openprim.net](https://openprim.net) | [All packages](https://openprim.net/packages) | [Using it with an AI agent](https://openprim.net/agents) | [npm](https://www.npmjs.com/org/openprim)

## Quickstart

Send an email with Resend:

```sh
npm install @openprim/mail
```

```ts
import { resend } from '@openprim/mail/resend'

const mail = resend(process.env.RESEND_API_KEY!)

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

- [@openprim/audit](https://openprim.net/packages/audit): Audit log for TypeScript apps: who changed what, and when. Drizzle on Postgres or Cloudflare D1.
- [@openprim/auth](https://openprim.net/packages/auth): Authentication for TypeScript apps in your own database: sign-in, sessions, password reset and API keys. Drizzle on Postgres or Cloudflare D1.
- [@openprim/auth-react](https://openprim.net/packages/auth-react): React hooks and components for login, sign-up, password reset and permission checks.
- [@openprim/entitlements](https://openprim.net/packages/entitlements): Subscription plans and feature gating for TypeScript apps: who has which plan, and what it includes. Drizzle and Postgres.
- [@openprim/tenancy](https://openprim.net/packages/tenancy): Teams, roles and permissions (RBAC) for multi-tenant TypeScript apps. Drizzle on Postgres or Cloudflare D1.

### Money

- [@openprim/affiliate](https://openprim.net/packages/affiliate): Affiliate and referral program for TypeScript apps: links, commissions and payouts with Stripe or PayPal. Drizzle and Postgres.
- [@openprim/affiliate-react](https://openprim.net/packages/affiliate-react): React hooks for an affiliate or referral dashboard: links, earnings and payout requests.
- [@openprim/billing](https://openprim.net/packages/billing): One TypeScript API for Stripe and PayPal payments: charges, refunds, saved cards and webhooks. Takes payments through Morning, too.
- [@openprim/billing-react](https://openprim.net/packages/billing-react): Stripe's payment form for React, with hooks to confirm the payment.
- [@openprim/invoicing](https://openprim.net/packages/invoicing): Send invoices through Morning or your own provider, without issuing the same one twice.
- [@openprim/ledger](https://openprim.net/packages/ledger): Balances, credits and wallets in TypeScript, with a full history and checks against overspending. Drizzle and Postgres.
- [@openprim/metering](https://openprim.net/packages/metering): Usage metering and limits for SaaS plans in TypeScript: count what each customer uses and stop at the limit. Drizzle and Postgres.
- [@openprim/tax](https://openprim.net/packages/tax): Sales tax and VAT in TypeScript: your own rates by country, state and category, or Stripe Tax.

### Commerce

- [@openprim/commerce-cart](https://openprim.net/packages/commerce-cart): Shopping cart in TypeScript for guests and signed-in users, saved in your own Postgres with Drizzle.
- [@openprim/commerce-cart-react](https://openprim.net/packages/commerce-cart-react): A cart provider and hooks for React.
- [@openprim/commerce-catalog](https://openprim.net/packages/commerce-catalog): Product catalog for ecommerce apps in TypeScript: products, variants, categories and prices, with Drizzle and Postgres.
- [@openprim/commerce-catalog-react](https://openprim.net/packages/commerce-catalog-react): React hooks for product pages and lists.
- [@openprim/commerce-checkout](https://openprim.net/packages/commerce-checkout): Checkout for ecommerce apps in TypeScript: from cart to paid order with Stripe or PayPal, on Drizzle and Postgres.
- [@openprim/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react): React hooks for starting and confirming checkout.
- [@openprim/commerce-fulfillment](https://openprim.net/packages/commerce-fulfillment): Order fulfillment in TypeScript: parcels with tracking numbers, digital downloads and vouchers, on Drizzle and Postgres.
- [@openprim/commerce-inventory](https://openprim.net/packages/commerce-inventory): Inventory for ecommerce apps in TypeScript: hold stock during checkout so two buyers never get the same item. Drizzle and Postgres.
- [@openprim/commerce-marketplace](https://openprim.net/packages/commerce-marketplace): Multi-vendor marketplace in TypeScript: sellers, split orders, commission and payouts with Stripe Connect. Drizzle and Postgres.
- [@openprim/commerce-marketplace-react](https://openprim.net/packages/commerce-marketplace-react): React hooks for a multi-vendor marketplace: a seller dashboard with products, orders and earnings.
- [@openprim/commerce-orders](https://openprim.net/packages/commerce-orders): Orders, payments, returns and partial refunds for ecommerce apps in TypeScript, with Drizzle and Postgres.
- [@openprim/commerce-orders-react](https://openprim.net/packages/commerce-orders-react): React hooks for order lists and order pages.
- [@openprim/commerce-promotions](https://openprim.net/packages/commerce-promotions): Discount and coupon codes for ecommerce apps in TypeScript, with usage limits. Drizzle and Postgres.
- [@openprim/commerce-reviews](https://openprim.net/packages/commerce-reviews): Ratings and reviews from people who bought the product, with moderation and seller replies.
- [@openprim/commerce-reviews-react](https://openprim.net/packages/commerce-reviews-react): React hooks to show and collect reviews.
- [@openprim/inventory](https://openprim.net/packages/inventory): Stock across several locations: receipts, transfers, counts and cost of goods.

### Content and language

- [@openprim/blocks](https://openprim.net/packages/blocks): Read, change and write the block format of WordPress in TypeScript, without WordPress. For Node and Cloudflare Workers.
- [@openprim/blocks-react](https://openprim.net/packages/blocks-react): Visual block editor for React that reads and saves the block content of WordPress.
- [@openprim/comments](https://openprim.net/packages/comments): Comment system for any page or record: threaded comments with moderation. Drizzle on Postgres or Cloudflare D1.
- [@openprim/consent](https://openprim.net/packages/consent): Cookie consent for TypeScript apps: read what a visitor agreed to and check that it still counts, on the server and in the browser.
- [@openprim/consent-react](https://openprim.net/packages/consent-react): Cookie consent banner and hook for React, with a button to reject all next to the one to accept all.
- [@openprim/content](https://openprim.net/packages/content): An embedded headless CMS for Astro, Hono and Cloudflare Workers apps: drafts, scheduling and versions on D1 or Postgres.
- [@openprim/content-react](https://openprim.net/packages/content-react): React editor and hooks for an embedded CMS: write, autosave, schedule and publish posts from your own admin page.
- [@openprim/fields](https://openprim.net/packages/fields): Custom fields and content blocks for any record, with filters. Drizzle on Postgres or Cloudflare D1.
- [@openprim/fields-react](https://openprim.net/packages/fields-react): React editors for custom fields and content blocks, for the admin page of your own CMS.
- [@openprim/forms](https://openprim.net/packages/forms): Contact forms for TypeScript apps: validation, spam protection, and submissions saved in your Postgres or Cloudflare D1.
- [@openprim/forms-react](https://openprim.net/packages/forms-react): React components for contact forms and their submissions, with server errors at the right field.
- [@openprim/i18n](https://openprim.net/packages/i18n): Translations, plurals, number formats, right-to-left text and locale URLs.
- [@openprim/i18n-content](https://openprim.net/packages/i18n-content): Translations for database records: product and post texts in several languages. Drizzle on Postgres or Cloudflare D1.
- [@openprim/i18n-react](https://openprim.net/packages/i18n-react): Translations and text direction in your React components.
- [@openprim/i18n-translator](https://openprim.net/packages/i18n-translator): Translate database content with AI in TypeScript, and keep translations up to date when the original changes.
- [@openprim/menus](https://openprim.net/packages/menus): Nested navigation menus for a CMS or a shop. Drizzle on Postgres or Cloudflare D1.
- [@openprim/menus-react](https://openprim.net/packages/menus-react): React editor for nested navigation menus, for the admin page of your own CMS.
- [@openprim/seo](https://openprim.net/packages/seo): Sitemaps, robots.txt, canonical URLs, hreflang and structured data.
- [@openprim/taxonomy](https://openprim.net/packages/taxonomy): Categories, tags and other terms for any record: posts, products or customers. Drizzle on Postgres or Cloudflare D1.
- [@openprim/visits](https://openprim.net/packages/visits): Page views and visits of your site without cookies or a tracker. Drizzle on Postgres or Cloudflare D1.

### Messages and support

- [@openprim/helpdesk](https://openprim.net/packages/helpdesk): Helpdesk conversations with status history, attachments and response deadlines.
- [@openprim/mail](https://openprim.net/packages/mail): One email API for TypeScript: send with Resend, Postmark, Amazon SES, Brevo or SendGrid, and switch providers in one file.
- [@openprim/marketing](https://openprim.net/packages/marketing): Contact lists and campaigns that check consent and unsubscribes before anything is sent.
- [@openprim/notifications](https://openprim.net/packages/notifications): In-app notifications, email and web push for TypeScript apps, with the inbox in your own Postgres or Cloudflare D1.
- [@openprim/notifications-react](https://openprim.net/packages/notifications-react): Notification bell and list for React, for in-app notifications from your own database.
- [@openprim/webhooks](https://openprim.net/packages/webhooks): Outgoing webhooks for your app: signed, tried again when they fail, with a log. Drizzle on Postgres or Cloudflare D1.

### Foundations

- [@openprim/ai](https://openprim.net/packages/ai): One API for generating text with different AI providers, plus structured evaluation.
- [@openprim/cache](https://openprim.net/packages/cache): A typed cache for memory, Redis or Cloudflare KV.
- [@openprim/db](https://openprim.net/packages/db): Typed Drizzle client for Postgres, Neon and Cloudflare D1, with transactions, locks and a rate limiter.
- [@openprim/jobs](https://openprim.net/packages/jobs): Job queue and scheduler for TypeScript on your own Postgres or Cloudflare D1, with retries. Works with Drizzle.
- [@openprim/realtime](https://openprim.net/packages/realtime): WebSocket client that reconnects on its own, with typed events, plus helpers for Cloudflare Workers.
- [@openprim/realtime-react](https://openprim.net/packages/realtime-react): React hooks for WebSockets: live events, connection status and who is online.
- [@openprim/record-store](https://openprim.net/packages/record-store): Append-only records you can page through, in memory, Postgres or D1.
- [@openprim/sandbox](https://openprim.net/packages/sandbox): Runs JavaScript that you don't trust, such as plugins and customer rules, with limits. For Node and Cloudflare Workers.
- [@openprim/search](https://openprim.net/packages/search): One search across everything in your app, with results grouped by type.
- [@openprim/uploads](https://openprim.net/packages/uploads): Image uploads in TypeScript: from the browser straight to S3 or Cloudflare R2, with a size limit and a check of the real file type.
- [@openprim/uploads-react](https://openprim.net/packages/uploads-react): React upload hook with progress, and a media library for your admin page.
- [@openprim/util](https://openprim.net/packages/util): Small TypeScript helpers for web apps: encryption, CSRF, rate limits per visitor, health checks and config.

### Interface

- [@openprim/perf-react](https://openprim.net/packages/perf-react): Measures Core Web Vitals in your React app.
- [@openprim/query-react](https://openprim.net/packages/query-react): TanStack Query helpers for prefetching, optimistic updates and saved caches.
- [@openprim/ui-astryx](https://openprim.net/packages/ui-astryx): The React components of Astryx, such as buttons, inputs and menus, for apps that also have visitors with an older Firefox or Safari.
- [@openprim/ui-editor](https://openprim.net/packages/ui-editor): Rich text (WYSIWYG) editor component for React, built on Tiptap.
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
