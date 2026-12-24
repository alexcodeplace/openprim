# @openprim/marketing

Contact lists and campaigns that check consent and unsubscribes before anything is sent.

More on the package page: [openprim.net/packages/marketing](https://openprim.net/packages/marketing)

```sh
npm install @openprim/marketing @openprim/util
```

```ts
import { confirmDoubleOptIn, createMemoryComplianceStore, executeCompliantSend } from '@openprim/marketing'
import { hmacSign } from '@openprim/util/crypto'

const secret = process.env.UNSUBSCRIBE_SECRET! // a long random text that only your app knows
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
      oneClickUnsubscribeUrl: async (email) => {
        const token = await hmacSign(`unsubscribe:${email}`, secret)
        return `https://example.com/unsubscribe?${new URLSearchParams({ email, token })}`
      },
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
- `unconfirmed`: they may have the email or not. Brevo has had it in the last 30 minutes, or Resend has had it in the last 24 hours with another link, and sent nothing now.

Somebody who is on two of your lists gets one email.

## When a campaign stops halfway

It throws when the problem is everybody's: a wrong key, no answer, too many requests, or an account that the provider has stopped. It also throws after 100 refusals by the provider in a row. Those 100 are in `refused`, so send it to them too if their addresses are fine. If anybody can have the email by then, you get a `CampaignStoppedError` with the same three lists and a fourth, `remaining`. Send the campaign to those people when the problem is gone:

```ts
import { CampaignStoppedError } from '@openprim/marketing'

let only: string[] | undefined // everybody at first
await tryAgainLater(async () => { // calls this again after a while when it throws
  try {
    await marketing.sendCampaign('spring', { ...options, only })
  } catch (error) {
    // Save them in your database if your app can restart before the next try.
    if (error instanceof CampaignStoppedError) only = error.result.remaining
    throw error // any other error means that this call has sent nothing
  }
})
```

Without `only`, everybody gets it again through Amazon SES, Postmark and SendGrid. Resend skips people for 24 hours and Brevo for 30 minutes, as long as the texts stay the same. When you correct one, pass `only` too. The person at whom it stopped is in `unconfirmed` when the provider didn't answer. `error.cause` says what went wrong.

Two calls for one campaign at the same time send everybody two emails through Amazon SES, Postmark and SendGrid. Mark the campaign in your database first, as in `UPDATE campaigns SET sending = true WHERE id = $1 AND NOT sending`, and send it only if that changed a row. Going on with `only` after a stop is part of the same run, so keep the mark until then.

A campaign with the same name and the same texts as one before counts as that one, at Resend for 24 hours and at Brevo for 30 minutes. To send it again that soon, give it another name.

## Campaigns through Brevo

`@openprim/marketing/brevo` hands the whole campaign to Brevo, so it can't stop halfway and doesn't take `only`. Everybody on the campaign's lists is checked first. The people who may have it go on a new list in Brevo, and the campaign goes to that list alone. The others are in `refused`, and so is everybody who has unsubscribed at Brevo.

Call `sendCampaign` or `scheduleCampaign` again for a campaign that isn't out yet, and everybody on the lists that you first gave it is checked again. Two calls at the same time send it once, and only to people whom one of them has checked.

A campaign that Brevo has sent, or that you have archived there, doesn't go out again: the call throws. Make a new one to send it once more.

If something can't be read or changed on the way, the call throws and doesn't start the campaign. One that you had scheduled before stays scheduled, for the people of the last check. If Brevo doesn't answer the last request, the campaign may be on its way, so look there before you send it again. When Brevo asks for a pause, `sendCampaign` waits up to a minute and goes on. For a longer pause it throws, and `error.retryAfterMs` says how long.

- The new lists stay in your account, with names such as `Campaign 7, people with consent from lists 1, 2 (a8d6819a7c320584)`. Don't change a name while its campaign is still to go out, because it says where to check again. `createList` refuses such names. `adapter.deleteFinishedCampaignLists()` deletes the lists that are done.
- When you delete one of the first lists, the campaign can't be checked again, and the call throws. Choose its lists in Brevo again then.
- A campaign to a segment is refused, because the people in it can't be checked.
- To schedule one, pass the same options as to `sendCampaign`: `scheduleCampaign(adapter, id, time, options)`. Consent is checked when you call it. If somebody unsubscribes in your app before the campaign goes out, call `adapter.removeContact(email)`. When you schedule it again and nobody may get it any more, it's suspended. Make it a draft again in Brevo before you schedule it once more.

### Delete the lists of finished campaigns

```ts
const { deleted, kept } = await adapter.deleteFinishedCampaignLists()
```

Call it once a day or so. It deletes a list when its campaign has been sent or is gone, and no other email, SMS or WhatsApp campaign that is still to go out needs it. Lists that you made yourself are never touched, not even with the same name. If Brevo can't be read to the end, nothing is deleted.

The list of a campaign that you have archived stays, because Brevo no longer says whether the campaign was sent. Delete such a list in Brevo.

Automations and forms in Brevo are not looked at. If you use one of these lists for something else, rename it, and it stays.

Brevo doesn't say what it answers in an account without SMS or WhatsApp. If it's an error, the call throws and deletes nothing, and you can delete the lists in Brevo.

If people can unsubscribe from single lists in your account, keep these lists. Brevo may only know then that somebody has unsubscribed from the list of one campaign, and `sendCampaign` looks there before the next one to the same people.

### Automations

Brevo starts an automation on a list for everybody who joins that list, so `createAutomation` refuses to make one. Make it in Brevo with a [custom event](https://developers.brevo.com/reference/create-event) as the trigger. Your app then sends the event for each person who may get the emails, right after checking their consent.

## Unsubscribe links

Whoever has an unsubscribe link can unsubscribe that person, so the one in the first example has a token that only your app can make. Check it when somebody uses the link:

```ts
import { hmacVerify } from '@openprim/util/crypto'

const secrets = [secret] // when you change the secret, add the old one here

export async function POST(request: Request) {
  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email') ?? ''
  const token = searchParams.get('token') ?? ''
  const valid = await Promise.all(secrets.map((known) => hmacVerify(`unsubscribe:${email}`, known, token)))
  if (!valid.includes(true)) return new Response('This link is not valid.', { status: 403 })

  await compliance.addSuppression({ email, reason: 'unsubscribe', suppressedAt: new Date().toISOString() })
  return new Response('You have unsubscribed.')
}
```

People open old emails, so their links have to work for years. Sign with the newest secret, and accept the ones before it too.

Mail apps send this `POST` when somebody presses their unsubscribe button. For a `GET`, show a page with a button that does the same, because some mail servers open every link in an email.

The link has to start with `https://` and can have up to 978 characters. It's checked for everybody before the first email goes out.

### A link that people can see

The headers make the button in the mail app. Nothing is added to the text of your emails, so put a link there too. Everybody's own is in the headers:

```ts
function withLink<Message extends { html?: string; text?: string; headers?: Record<string, string> }>(message: Message): Message {
  const link = message.headers!['List-Unsubscribe']!.slice(1, -1) // it stands between < and >
  return {
    ...message,
    html: `${message.html}<p><a href="${link.replaceAll('&', '&amp;')}">Unsubscribe</a></p>`,
    text: message.text && `${message.text}\n\nUnsubscribe: ${link}`,
  }
}
```

- With `executeCompliantSend`, send `withLink(message)` instead of `message`.
- With `createSelfManaged`, pass `mail: { send: (message) => mail.send(withLink(message)) }`.
- For a campaign through Brevo, write `<a href="{{ unsubscribe }}">Unsubscribe</a>` into its `html`. [Brevo puts everybody's own link there](https://help.brevo.com/hc/en-us/articles/209553645-Insert-a-custom-unsubscribe-link-in-your-emails).

### At Postmark

Postmark asks for a [broadcast stream](https://postmarkapp.com/support/article/1207-how-to-create-and-send-through-message-streams) for newsletters: `postmark(serverToken, { messageStream: 'broadcast' })`. It [puts its own unsubscribe link](https://postmarkapp.com/support/article/1299-how-to-include-a-list-unsubscribe-header) in these emails and sends nothing more to people who use it. Its [webhook](https://postmarkapp.com/developer/webhooks/subscription-change-webhook) tells your app who they are. To use your own link there, ask Postmark's support.

Keep contacts, consent and unsubscribes in your own database. Set up SPF, DKIM and DMARC for your domain, then declare them in `legal`.
