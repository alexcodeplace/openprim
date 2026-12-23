# @openprim/marketing

Contact lists and campaigns that check consent and unsubscribes before anything is sent.

More on the package page: [openprim.net/packages/marketing](https://openprim.net/packages/marketing)

```sh
npm install @openprim/marketing
```

```ts
import { confirmDoubleOptIn, createMemoryComplianceStore, executeCompliantSend } from '@openprim/marketing'

const compliance = createMemoryComplianceStore() // for trying it out; write one over your database
await confirmDoubleOptIn(compliance, 'ada@example.com', 'EU')

const result = await executeCompliantSend(
  compliance,
  {
    campaignId: 'spring',
    campaign: {
      id: 'spring', name: 'Spring', subject: 'Spring sale', html: '<p>Hello</p>', listIds: ['news'], region: 'EU',
    },
    recipients: ['ada@example.com', 'bob@example.com'],
    legal: {
      region: 'EU',
      legal: { spf: true, dkim: true, dmarc: true, physicalPostalAddress: '1 Example Street', advertisingLabel: 'Advertisement' },
      oneClickUnsubscribeUrl: (email) => `https://example.com/unsubscribe?email=${encodeURIComponent(email)}`,
    },
    trackingBaseUrl: 'https://example.com/t',
  },
  async (message) => console.log(message.email, message.headers), // hand it to your mail provider
)
// result.sent is ['ada@example.com']; result.refused says that Bob has not confirmed.
```

`@openprim/marketing/brevo` sends through Brevo, and `@openprim/marketing/self-managed` sends through your own mail setup and lists. Check `adapter.supports` to see if an adapter does segments, scheduling or automation.

## When an address is refused

One bad address doesn't stop the others. `sendCampaign` gives you three lists:

- `sent`: the provider took the email.
- `refused`: nobody sent it. `code` says why: `suppressed`, `unconfirmed-consent`, or `not-accepted` when your mail setup or the provider refused the address.
- `unconfirmed`: they may have the email or not. Brevo has had it in the last 30 minutes, or Resend has had this campaign for them in the last 24 hours with another text or link, and sent nothing now.

Somebody who is on two of your lists gets one email.

## When a campaign stops halfway

It throws when the problem is everybody's: a wrong key, no answer, too many requests, or an account that the provider has stopped. It also throws after 100 refusals by the provider in a row. Those 100 are in `refused`, so send it to them too if their addresses are fine. If anybody can have the email by then, you get a `CampaignStoppedError` with the same three lists and a fourth, `remaining`. Send the campaign to those people when the problem is gone:

```ts
import { CampaignStoppedError } from '@openprim/marketing'

try {
  await marketing.sendCampaign('spring', options)
} catch (error) {
  if (!(error instanceof CampaignStoppedError)) throw error // nobody has the email
  const { remaining } = error.result
  await tryAgainLater(() => marketing.sendCampaign('spring', { ...options, only: remaining }))
}
```

Without `only`, everybody gets it again through Amazon SES, Postmark and SendGrid. Resend skips people for 24 hours and Brevo for 30 minutes. The person at whom it stopped is in `unconfirmed` when the provider didn't answer. `error.cause` says what went wrong.

`@openprim/marketing/brevo` hands the whole campaign to Brevo, so it can't stop halfway and doesn't take `only`.

The unsubscribe link has to start with `https://` and can have up to 978 characters. Put a token in it that only your app can make, because whoever has the link can unsubscribe that person. It's checked for everybody before the first email goes out.

Keep contacts, consent and unsubscribes in your own database. Set up SPF, DKIM and DMARC for your domain, then declare them in `legal`.
