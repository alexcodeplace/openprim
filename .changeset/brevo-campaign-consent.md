---
"@openprim/marketing": minor
"@openprim/mail": patch
---

A campaign through `@openprim/marketing/brevo` goes to the people whose consent has been checked, and to nobody else. `sendCampaign` reads the campaign's lists to the end, puts the people who may have it on a new list in Brevo, and sends to that list. Everybody else is in `refused`, with the people who have unsubscribed at Brevo. If anything can't be read or changed on the way, nothing is sent.

What changes in your app:

- Brevo gets a list for each campaign, named `Campaign 7, people with consent`. Delete it when the campaign is out.
- `scheduleCampaign` checks too when you use Brevo, so it needs the options of `sendCampaign` as its last argument. It returns `sent` and `refused`.
- A campaign to a segment is refused, because the people in it can't be checked.
- When Brevo asks for a pause, `sendCampaign` waits up to a minute. For a longer one it throws, with the time in `error.retryAfterMs`.

In a campaign that stops halfway, a person whose email could not be sent at all is in `remaining` and not in `unconfirmed`.

`@openprim/mail` refuses an API key for Brevo, Postmark or SendGrid with letters that no request can carry, as a `MailValidationError`, so the email isn't tried again.
