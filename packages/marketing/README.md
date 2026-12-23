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
- `unconfirmed`: Brevo has had this email in the last 30 minutes and sent nothing now. The first try may have gone out or not.

It throws when the problem is everybody's: a wrong key, no answer, or too many requests. Some people can have the email by then. Call it again with the same campaign, and who gets it twice depends on your provider. Resend skips them for 24 hours and Brevo for 30 minutes. Amazon SES, Postmark and SendGrid send it to them again.

The unsubscribe link can have up to 978 characters. It's checked for everybody before the first email goes out.

Keep contacts, consent and unsubscribes in your own database. Set up SPF, DKIM and DMARC for your domain, then declare them in `legal`.
