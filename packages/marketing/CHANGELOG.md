# @openprim/marketing

## 0.2.0

### Minor Changes

- 21f86cc: `createAutomation` with `@openprim/marketing/brevo` throws an `UnsupportedOperation`, and `adapter.supports.automation` is `false`. Brevo starts an automation on a list for everybody who joins it, with or without consent. Make the automation in Brevo with a custom event as the trigger, and send the event for the people who may get it. Automations that exist in your Brevo account are not changed.
  
  If you wrote an adapter of your own, its new field `unsupported` can say what to use instead of a capability that is missing.
- 5e8f440: A campaign through `@openprim/marketing/brevo` goes to the people whose consent has been checked, and to nobody else. `sendCampaign` reads the campaign's lists to the end, puts the people who may have it on a new list in Brevo, and sends to that list. Everybody else is in `refused`, with the people who have unsubscribed at Brevo. If anything can't be read or changed on the way, nothing is sent.
  
  What changes in your app:
  
  - Brevo gets a list for each campaign, with a name such as `Campaign 7, people with consent from lists 1, 2 (a8d6819a7c320584)`. Call `adapter.deleteFinishedCampaignLists()` once a day or so to delete the ones whose campaign is out. It leaves every other list alone.
  - `scheduleCampaign` checks too when you use Brevo, so it needs the options of `sendCampaign` as its last argument. It returns `sent` and `refused`.
  - Send or schedule a campaign again that isn't out yet, and everybody on its first lists is checked again. If nobody may get it any more, a scheduled one is suspended.
  - Call `scheduleCampaign` once more for each campaign that is scheduled when you update, so that its people are checked.
  - `createList` refuses names like the one above, because they are kept for these lists.
  - A campaign to a segment is refused, because the people in it can't be checked.
  - When Brevo asks for a pause, `sendCampaign` waits up to a minute. For a longer one it throws, with the time in `error.retryAfterMs`.
  
  `lists()` and `syncSuppression()` give you everything that is in your Brevo account, and not only the first 50.
  
  In a campaign that stops halfway, a person whose email could not be sent at all is in `remaining` and not in `unconfirmed`.
  
  `@openprim/mail` refuses an API key for Brevo, Postmark or SendGrid with letters that no request can carry, as a `MailValidationError`, so the email isn't tried again.
- 55e818d: `oneClickUnsubscribeUrl` can be an async function. That way you can sign each link with `hmacSign` from `@openprim/util/crypto`, and only your app can make one. The README shows how to check it.
  
  Through `@openprim/marketing/self-managed`, a campaign with other texts reaches everybody, also when Resend has had one with the same name in the last 24 hours. That goes for a campaign whose text you correct, too: pass `only: error.result.remaining` to send it to the people who don't have it yet.
  
  Let a campaign finish before you update. Resend and Brevo don't recognize its emails afterwards, so sending the whole campaign again would reach everybody again.
- ed9d3a3: A campaign that stops halfway says who has the email. `sendCampaign` and `executeCompliantSend` throw a `CampaignStoppedError` then, with `sent`, `unconfirmed`, `refused` and `remaining` in `error.result`, and what went wrong in `error.cause`. Before, you got that error itself. Pass `only: error.result.remaining` to `sendCampaign` to go on with the others. Without it, everybody gets the email again through Amazon SES, Postmark and SendGrid. Any other error means that nobody has it.
  
  An account that Amazon SES, Postmark or Brevo has stopped also stops the campaign, and so do 100 refusals by the provider in a row. Addresses that are none don't count for that.
  
  `@openprim/marketing/brevo` throws when Brevo can't tell who a campaign is for. It used to return a result without people.
- 0df6dea: Update these four together if your app has more than one of them.
  
  Your `headers` and `tags` reach every provider now, or `mail.send()` refuses the message before it sends anything:
  
  - Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
  - Postmark gets your `tags` as metadata: up to 10, with 20 characters in a name and 80 in a value. Brevo gets them as tags. SendGrid refuses more than 10, where the rest used to be left out.
  - Brevo gets the names of recipients apart from their addresses, up to 70 characters each.
  - A header or tag that is `undefined` is left out, and `null` is refused.
  
  An email that went out without its headers or tags before can be refused now. Check the limits above if you send through Amazon SES, Postmark, Brevo or SendGrid.
  
  Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try sent the email again. Now Brevo sends nothing for a key it has had in the last 30 minutes, and `mail.send()` returns `duplicate: true`: Brevo has seen the key, which doesn't say if the first email went out. After 30 minutes a second try can send the email twice. Amazon SES, Postmark and SendGrid have no such key, and it is still left out there.
  
  `error.message` has no addresses and none of the provider's words anymore, in `@openprim/marketing/brevo` too. The words are in `error.cause`, so log the message and not the whole error. `error.status` has the status of the provider's answer, which is `error.cause.status` in `@openprim/marketing/brevo`. An invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use the status or `error.cause`. Too many requests are `retryable` at every provider.
  
  A campaign goes on after an address that is refused, and lists it in `refused` with the code `not-accepted`. Before, everybody after it got nothing. People whose email Brevo or Resend has had already are in the new list `unconfirmed`. Somebody who is on two lists gets one email. Unsubscribe links with letters such as Hebrew ones are encoded, and one that is too long or doesn't start with `https://` stops the campaign before the first email.
  
  The email channel of `@openprim/notifications` recognizes a refused message when your app has two copies of `@openprim/mail`, and doesn't try it again. An email that Brevo has had already has the status `deduped`.

### Patch Changes

- Updated dependencies [5e8f440]
- Updated dependencies [0df6dea]
- Updated dependencies [b725a60]
- Updated dependencies [711cdc6]
- Updated dependencies [6aa3ecf]
- Updated dependencies [4a081aa]
- Updated dependencies [55e818d]
  - @openprim/mail@0.4.0

## 0.1.6

### Patch Changes

- Updated dependencies [d220c4b]
- Updated dependencies [f1ed793]
- Updated dependencies [4ccf8b4]
- Updated dependencies [387be4e]
  - @openprim/mail@0.3.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c8558d1: Installing this package no longer installs `@openprim/db` and `drizzle-orm`. If your own code imports them, run `npm install @openprim/db drizzle-orm`.
- Updated dependencies [3dd68e8]
  - @openprim/mail@0.2.4

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/mail@0.2.2

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/mail@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/mail@0.2.0
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.0

#### Minor Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

#### Patch Changes

- Updated dependencies [a437c52]
  - `mail` (0.2.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `db` (0.4.0)
  - `mail` (0.1.1)

### 0.0.5

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.0.4

#### Patch Changes

- 254aff0: Add Brevo-native double-opt-in contact creation and immutable contact upserts.

### 0.0.3

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [0170476]
  - `mail` (0.1.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
  - `mail` (0.0.1)
