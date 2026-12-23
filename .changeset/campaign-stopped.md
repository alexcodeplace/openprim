---
"@openprim/marketing": minor
---

A campaign that stops halfway says who has the email. `sendCampaign` and `executeCompliantSend` throw a `CampaignStoppedError` then, with `sent`, `unconfirmed`, `refused` and `remaining` in `error.result`, and what went wrong in `error.cause`. Before, you got that error itself. Pass `only: error.result.remaining` to `sendCampaign` to go on with the others. Without it, everybody gets the email again through Amazon SES, Postmark and SendGrid. Any other error means that nobody has it.

An account that Amazon SES, Postmark or Brevo has stopped also stops the campaign, and so do 100 refusals by the provider in a row. Addresses that are none don't count for that.

`@openprim/marketing/brevo` throws when Brevo can't tell who a campaign is for. It used to return a result without people.
