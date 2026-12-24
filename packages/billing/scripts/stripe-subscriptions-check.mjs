// Checks subscriptions against a real Stripe test account: what our tests can only assume about Stripe.
// It asks for the secret key of a test account or a sandbox, and never shows it. It makes customers, prices and subscriptions there. At the
// end, and after Ctrl-C, it removes them, and archives the product, because Stripe keeps one that has prices.
// One part needs you in the browser, with a test card. Build the packages first: pnpm --filter @openprim/billing... build
import { setTimeout as sleep } from 'node:timers/promises'
import Stripe from 'stripe'
import { pglite } from '@openprim/db/pglite'
import { dbSubscriptions, pushSchema, subscriptionSchema } from '@openprim/billing/subscriptions'
import { stripeSubscriptions } from '@openprim/billing/subscriptions/stripe'

const DAY = 24 * 60 * 60
const pages = { returnUrl: 'https://example.com/plan', cancelUrl: 'https://example.com/plan' }

async function askSecret(question) {
  if (process.env.STRIPE_SECRET_KEY) return process.env.STRIPE_SECRET_KEY.trim()
  if (!process.stdin.isTTY) throw new Error('Set STRIPE_SECRET_KEY, or run this in a terminal')
  process.stdout.write(question)
  process.stdin.setRawMode(true).resume().setEncoding('utf8')
  let text = ''
  for await (const part of process.stdin) {
    if (part.includes('\u0003')) process.exit(1)
    const end = part.search(/[\r\n]/)
    text += end < 0 ? part : part.slice(0, end)
    if (end >= 0) {
      // Otherwise Ctrl-C would do nothing from here on.
      process.stdin.setRawMode(false)
      break
    }
  }
  process.stdout.write('\n')
  return text.trim()
}

const secretKey = await askSecret('Secret key of your Stripe test account (sk_test_… or rk_test_…, it is not shown): ')
if (!/^(?:sk|rk)_test_/.test(secretKey)) {
  console.error('This is not a key for tests. Nothing was done.')
  process.exit(1)
}
const apiVersion = process.env.STRIPE_API_VERSION
const stripe = new Stripe(secretKey, { apiVersion: apiVersion ?? '2026-04-22.dahlia' })

const results = []
const clean = (text) => String(text).replaceAll(secretKey, '(key)')
/** One question to Stripe. An answer that isn't the expected one doesn't stop the others. */
async function check(question, work) {
  try {
    const answer = await work()
    results.push([answer === false ? 'NO' : 'YES', question, typeof answer === 'string' ? answer : ''])
  } catch (error) {
    results.push(['NO', question, [error.type, error.code, error.param, error.message].filter(Boolean).join(' | ')])
  }
  const [answer, , more] = results.at(-1)
  console.log(clean(`${answer.padEnd(4)}${question}${more ? `\n      ${more}` : ''}`))
}
const must = (condition, message) => { if (!condition) throw new Error(message) }
const sameTime = (date, seconds) => date instanceof Date && Math.abs(date.getTime() / 1000 - seconds) < 5
async function until(work, seconds = 60) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const answer = await work()
    if (answer || Date.now() > end) return answer
    await sleep(3000)
  }
}

const db = pglite(subscriptionSchema)
await pushSchema(db)
const booked = new Map()
const ledger = { append: async ({ key, delta }) => {
  if (booked.has(key)) return { inserted: false, id: null }
  booked.set(key, delta)
  return { inserted: true, id: null }
} }
const changes = []
const problems = []
const started = Math.floor(Date.now() / 1000)
const undo = []
let cleaning
const cleanUp = () => cleaning ??= (async () => {
  console.log('\nCleaning up …')
  for (let step = undo.pop(); step; step = undo.pop()) await step().catch((error) => console.log(clean(`  ${error.message}`)))
  await db.$client.close()
})()
process.once('SIGINT', () => { void cleanUp().finally(() => process.exit(130)) })

try {
  const product = await stripe.products.create({ name: 'openprim check' })
  undo.push(() => stripe.products.update(product.id, { active: false }))
  const price = (unit_amount, interval = 'month') => stripe.prices.create({ product: product.id, currency: 'eur', unit_amount, recurring: { interval } })
  const [pro, team, year] = await Promise.all([price(1000), price(3000), price(10000, 'year')])
  const provider = stripeSubscriptions(secretKey, { stripe, plans: { pro: [pro.id, year.id], team: team.id } })
  const subscriptions = dbSubscriptions(db, { provider, ledger, onChange: (_tx, now) => { changes.push(now) }, onProblem: (problem) => { problems.push(problem) } })

  /** Our own clock at Stripe, so that a month takes seconds. */
  async function running(owner, card = 'pm_card_visa') {
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: started })
    undo.push(() => stripe.testHelpers.testClocks.del(clock.id))
    const customer = await stripe.customers.create({ name: 'openprim check', test_clock: clock.id })
    const method = await stripe.paymentMethods.attach(card, { customer: customer.id })
    const subscription = await stripe.subscriptions.create({ customer: customer.id, items: [{ price: pro.id }], default_payment_method: method.id })
    await subscriptions.adopt({ owner, plan: 'pro', providerRef: subscription.id })
    const advance = async (seconds) => {
      await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: seconds })
      must(await until(async () => (await stripe.testHelpers.testClocks.retrieve(clock.id)).status === 'ready', 180), 'the clock of Stripe did not get there')
    }
    const useCard = async (name) => {
      const next = await stripe.paymentMethods.attach(name, { customer: customer.id })
      await stripe.subscriptions.update(subscription.id, { default_payment_method: next.id })
      return next.id
    }
    return { ref: subscription.id, customer: customer.id, periodEnd: subscription.items.data[0].current_period_end, advance, useCard }
  }

  console.log('\nA month in seconds, with a clock of Stripe\n')
  const one = await running('one')
  await check('A subscription is read with its plan, and its period is on the price', async () => {
    const now = await subscriptions.get('one')
    must(now.plan === 'pro' && now.status === 'active' && sameTime(now.paidUntil, one.periodEnd), JSON.stringify(now))
  })
  await check('A bigger plan is paid at once, and more seats are, too', async () => {
    const { kind, subscription } = await subscriptions.change({ owner: 'one', plan: 'team', seats: 3, ...pages })
    must(kind === 'changed' && subscription.plan === 'team' && subscription.seats === 3, `${kind} ${JSON.stringify(subscription)}`)
    const { payments } = await provider.read(one.ref)
    must(payments.length === 2 && payments.every(({ current }) => current), `${payments.length} payments`)
  })
  await check('A smaller plan takes nothing, and the rest is a credit', async () => {
    const { subscription } = await subscriptions.change({ owner: 'one', plan: 'pro', seats: 1, ...pages })
    must(subscription.plan === 'pro' && sameTime(subscription.paidUntil, one.periodEnd), JSON.stringify(subscription))
    const { balance } = await stripe.customers.retrieve(one.customer)
    must(balance < 0, `the credit is ${balance}`)
  })
  await check('A card that wants a confirmation gives a page, and changes nothing before', async () => {
    const two = await running('two')
    await two.useCard('pm_card_authenticationRequired')
    const change = await subscriptions.change({ owner: 'two', plan: 'team', ...pages })
    must(change.kind === 'confirm' && change.url.startsWith('https://'), JSON.stringify(change))
    must((await subscriptions.refresh('two')).plan === 'pro', 'the plan changed before it was paid')
    must(await subscriptions.payPage('two') === change.url, 'payPage gives another page')
  })
  await check('A cancellation keeps the paid time, and can be taken back', async () => {
    const { subscription: canceled } = await subscriptions.cancel({ owner: 'one' })
    must(canceled.status === 'active' && sameTime(canceled.endsAt, one.periodEnd), JSON.stringify(canceled))
    must((await subscriptions.resume('one')).endsAt === null, 'it still ends')
  })
  await check('A cancellation comes before an end that somebody chose for later, and can be taken back', async () => {
    await stripe.subscriptions.update(one.ref, { cancel_at: one.periodEnd + 90 * DAY })
    const later = await subscriptions.refresh('one')
    must(sameTime(later.endsAt, one.periodEnd + 90 * DAY), JSON.stringify(later))
    const { subscription: canceled } = await subscriptions.cancel({ owner: 'one' })
    must(sameTime(canceled.endsAt, one.periodEnd), JSON.stringify(canceled))
    must((await subscriptions.resume('one')).endsAt === null, 'it still ends')
  })
  await check('The page for the card opens, and the card of the subscription can be moved to the customer', async () => {
    const before = await stripe.subscriptions.retrieve(one.ref)
    must(before.default_payment_method, 'the subscription has no card of its own')
    must((await subscriptions.cardPage({ owner: 'one', returnUrl: pages.returnUrl })).startsWith('https://'), 'no page')
    const after = await stripe.subscriptions.retrieve(one.ref)
    must(after.default_payment_method === null, 'Stripe did not let go of the card of the subscription, so the general page of the portal was opened')
  })

  const three = await running('three')
  await check('While the invoice of the next month is a draft, the paid time is still the old one', async () => {
    await three.useCard('pm_card_chargeCustomerFail')
    await three.advance(three.periodEnd + 600)
    const { data: [invoice] } = await stripe.invoices.list({ subscription: three.ref, limit: 1 })
    const now = await subscriptions.refresh('three')
    must(sameTime(now.paidUntil, three.periodEnd), `the invoice is "${invoice.status}", and paidUntil is ${now.paidUntil.toISOString()}`)
    return `the invoice is "${invoice.status}", and the subscription is "${now.status}"`
  })
  await check('After a failed payment, the paid time is still the old one', async () => {
    await three.advance(three.periodEnd + DAY / 2)
    const late = await until(async () => { const now = await subscriptions.refresh('three'); return now.status === 'late' && now }, 90)
    must(late, JSON.stringify(await subscriptions.get('three')))
    must(sameTime(late.paidUntil, three.periodEnd), `paidUntil is ${late.paidUntil.toISOString()}`)
    must((await subscriptions.payPage('three'))?.startsWith('https://'), 'no page for the open invoice')
  })
  await check('It goes on when the money comes', async () => {
    const card = await three.useCard('pm_card_visa')
    const { data: [open] } = await stripe.invoices.list({ subscription: three.ref, status: 'open' })
    await stripe.invoices.pay(open.id, { payment_method: card })
    const now = await subscriptions.refresh('three')
    must(now.status === 'active' && now.paidUntil.getTime() / 1000 > three.periodEnd + DAY, JSON.stringify(now))
  })
  await check('Two refunds of all that was paid end the plan and the subscription', async () => {
    const { paymentRef } = await subscriptions.get('three')
    await stripe.refunds.create({ payment_intent: paymentRef, amount: 400 })
    must((await subscriptions.refresh('three')).status === 'active', 'a part ended it')
    const rest = await stripe.refunds.create({ payment_intent: paymentRef })
    const event = { eventId: 'check', kind: 'other', raw: { object: 'event', type: 'refund.created', livemode: false, data: { object: rest } } }
    must(await subscriptions.handle(event), 'the refund was not found by its payment')
    must((await subscriptions.get('three')).active === false, 'the plan is still there')
    must((await stripe.subscriptions.retrieve(three.ref)).status === 'canceled', 'the subscription goes on at Stripe')
  })
  await check('From a year to a month, the paid time is the new month', async () => {
    const four = await running('four')
    await subscriptions.change({ owner: 'four', price: year.id, ...pages })
    const { subscription } = await subscriptions.change({ owner: 'four', price: pro.id, ...pages })
    const item = (await stripe.subscriptions.retrieve(four.ref)).items.data[0]
    must(sameTime(subscription.paidUntil, item.current_period_end), JSON.stringify(subscription))
    // The rest of the year pays the next month.
    await four.advance(item.current_period_end + DAY / 2)
    const later = await subscriptions.refresh('four')
    const next = (await stripe.subscriptions.retrieve(four.ref)).items.data[0]
    must(next.current_period_end > item.current_period_end, 'the month did not move on')
    must(later.status === 'active' && sameTime(later.paidUntil, next.current_period_end), JSON.stringify(later))
  })
  await check('A change with a bank debit works', async () => {
    const customer = await stripe.customers.create({ name: 'openprim check', email: 'check@example.com' })
    undo.push(() => stripe.customers.del(customer.id))
    const setup = await stripe.setupIntents.create({
      customer: customer.id, confirm: true, payment_method_types: ['sepa_debit'],
      payment_method_data: { type: 'sepa_debit', sepa_debit: { iban: 'DE89370400440532013000' }, billing_details: { name: 'openprim check', email: 'check@example.com' } },
      mandate_data: { customer_acceptance: { type: 'online', online: { ip_address: '127.0.0.1', user_agent: 'openprim check' } } },
    }, { apiVersion: '2026-04-22.dahlia' })
    const subscription = await stripe.subscriptions.create({ customer: customer.id, items: [{ price: pro.id }], default_payment_method: setup.payment_method })
    const first = await provider.read(subscription.id)
    must(first.status === 'agreed', `before the debit is there, it is "${first.status}"`)
    must(await until(async () => (await provider.read(subscription.id)).status === 'active', 60), 'the debit did not arrive within a minute')
    const change = await provider.change({ providerRef: subscription.id, priceRef: team.id, seats: 1, ...pages })
    return JSON.stringify(change)
  })

  console.log('\nThe page of Stripe\n')
  // Closes a page that nobody used, too.
  undo.push(async () => {
    const { subscription } = await subscriptions.cancel({ owner: 'buyer', now: true })
    if (subscription) await stripe.customers.del((await stripe.subscriptions.retrieve(subscription.providerRef)).customer)
  })
  const { url } = await subscriptions.start({ owner: 'buyer', plan: 'pro', seats: 2, email: 'check@example.com', ...pages })
  await check('A second click gives the same page', async () => (await subscriptions.start({ owner: 'buyer', plan: 'pro', seats: 2, ...pages })).url === url)
  await check('Another plan closes the first page', async () => {
    const other = await subscriptions.start({ owner: 'buyer', plan: 'team', ...pages })
    must(other.url !== url, 'it is the same page')
    console.log(`\n  Open this page, and pay with the card 4242 4242 4242 4242, any later date and any CVC:\n  ${other.url}\n\n  Waiting for up to ten minutes …\n`)
    must(await until(async () => (await subscriptions.refresh('buyer'))?.active, 600), 'nobody paid')
    must((await subscriptions.get('buyer')).plan === 'team', 'it has another plan')
  })
  if ((await subscriptions.get('buyer'))?.active) {
    await check('Nobody can start a second one now', () => subscriptions.start({ owner: 'buyer', plan: 'pro', ...pages }).then(() => false, (error) => error.code === 'ALREADY_SUBSCRIBED'))
    await check('The real messages of Stripe, from the last to the first and twice, change nothing any more', async () => {
      const messages = []
      for await (const message of stripe.events.list({ created: { gte: started }, limit: 100 })) messages.push(message)
      const [told, entries] = [changes.length, booked.size]
      let ours = 0
      for (const raw of [...messages, ...messages]) if (await subscriptions.handle({ eventId: raw.id, kind: 'other', raw })) ours++
      must(ours > 0, 'no message was about a subscription')
      const late = changes.slice(told).filter(({ owner }) => owner === 'buyer')
      must(late.length === 0, `the app heard ${late.length} more changes`)
      return `${ours} of ${messages.length * 2} messages were about our subscriptions, and ${booked.size - entries} payments or refunds were new in the books`
    })
  }
  await check('No problem was reported', async () => (problems.length === 0 ? true : (() => { throw new Error(problems.map(({ kind, message }) => `${kind}: ${message}`).join('\n      ')) })()))
} catch (error) {
  results.push(['NO', 'The check ran to its end', error.message])
} finally {
  await cleanUp()
}

console.log(`\nSend this back (Stripe API ${apiVersion ?? '2026-04-22.dahlia'}):\n`)
for (const [answer, question, more] of results) console.log(clean(`${answer.padEnd(4)}${question}${more ? `\n      ${more}` : ''}`))
process.exit(results.every(([answer]) => answer === 'YES') ? 0 : 1)
