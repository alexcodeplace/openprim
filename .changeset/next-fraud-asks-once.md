---
"@openprim/affiliate": minor
"@openprim/commerce-marketplace": minor
---

The fraud checks ask your app for the partner and the buyer once, in one call. A check that is switched off no longer needs its function, and the settings are a value that you pass.

**`FraudHostStore` from `@openprim/affiliate/fraud`**

| Before | After |
| --- | --- |
| `getUserPhoneIndex(id)`, `getUserIdentityRingFields(id)`, `getPhoneBlindIndexes(ids)`, `getUserCardFingerprint(id)`, `listReferrerCardFingerprints(id)` | `users(ids)`, which gives `[{ id, phoneIndex, emailIndex, cardFingerprints }]`. Say null for what you don't know, and leave out users who don't exist |
| `emailCanonicalIndex` | `emailIndex`, with the same value |
| `findExistingUserIdByEmailCanonical(email)`, one ID or undefined | `userIdsWithEmail(email)`, all IDs with this address |
| `countDistinctReferrersForRefereeCardFingerprint(fingerprint, exceptUserId)` | `userIdsWithCard(fingerprint)`, all IDs with this card. Who referred them is in our own tables |
| `countSignupsByEmailDomainInWindow(domain, hours)` | `signupsByDomain(domain, hours)` |
| `getPurchaseCreatedAt(purchaseId)` | `purchasedAt(purchaseId)` |
| `getLinkConversionStats(userId, days)` | `linkStats(userId, days)` |
| `getFraudConfig()` | gone. Pass `fraudConfig`, see below |
| types `UserIdentityRingFields`, `PhoneBlindIndexRow`, `LinkConversionStats` | `FraudUser`, `FraudUser`, `LinkStats` |

All of them but `users` are optional now, so TypeScript doesn't tell you when one is missing: `userIdsWithEmail` belongs to the check `email-canonical`, `signupsByDomain` to `email-catchall-domain`, `userIdsWithCard` to `payment-instrument`, `purchasedAt` and `linkStats` to `velocity-conversion`. When a check is on and its function is missing, you get an error that names both.

**Calls**

| Before | After |
| --- | --- |
| `bindReferralOnSignup(db, { …, host })` | `bindReferralOnSignup(db, { …, host, fraudConfig })` |
| `ReferralSettingsNotFoundError`, `isReferralSettingsNotFoundError` | gone. Without `fraudConfig` you get a `FraudContextError` with `field: 'fraudConfig'` |
| `await isSelfReferral(host, { referrerUserId, refereeUserId })` | `isSelfReferral(await fraudParties(host, { referrerUserId, refereeUserId }))`, with `fraudParties` from `@openprim/affiliate/fraud` |
| `reconcileProgramConversion(tx, { source, fraudHost }, …)` from `@openprim/affiliate/conversions` | `reconcileProgramConversion(tx, { source, fraudHost, fraudConfig }, …)` from `@openprim/commerce-marketplace/conversions` |
| `issueReferralWelcome` and `reviewReferralWelcome` with `{ source, fraudHost }` from `@openprim/affiliate/welcome` | with `{ source, fraudHost, fraudConfig }` from `@openprim/commerce-marketplace/welcome` |
| `fraudHost` in the `PurchaseComposition` of `@openprim/commerce-checkout/purchase` | `fraudHost` and `fraudConfig` in the one of `@openprim/commerce-marketplace/purchase`. Leave out both when `programs` is empty and no purchase with a program is left that can still be refunded |
| `getUserVisitorReference(id)` in `ProgramFraudHostStore` | `visitorRef` in what `users(ids)` gives |

**Checks of your own, with `registerAdapter`**

| Before | After |
| --- | --- |
| `ctx.referrerUserId`, `ctx.refereeUserId` at `EARN` | `ctx.referrer.id`, `ctx.referee.id` |
| `ctx.cardFingerprintReferrer`, `ctx.cardFingerprintReferee` | `ctx.referrer.cardFingerprints`, `ctx.referee.cardFingerprints` |
| `ctx.referrerEmailCanonical`, `ctx.refereeEmailCanonical` | `ctx.referrer.emailIndex`, `ctx.referee.emailIndex` |
| `ctx.refereeEmail`, `ctx.refereePhone` at `EARN` | gone, nothing filled them. At `SIGNUP` they stay |
| `ProgramEarnCtx` with `evidence` and `countBuyersWithIp`, when you run the checks for a program yourself | also `countReferrersOf(userIds)` |
| a check that calls `ctx.host.getPurchaseCreatedAt(…)`, for example | `needs: ['purchasedAt']` next to `key` and `points`, and `ctx.host.purchasedAt!(…)`. Then an app without that function gets an error that names it |

What the checks find differently:

- `payment-instrument` looks at all cards of the buyer, not only at the first one.
- `ip-cluster` counts sign-ups from one address, because `bindReferralOnSignup` saves the `ipHash` that you pass.
- `hashIp` from `@openprim/affiliate/security` counts an IPv6 address by its /64 network, because one visitor can take a new address in it for every request. Hashes of IPv6 addresses that are saved already don't match new ones. The checks look back only a short time, so you have nothing to do.
- `email-canonical` finds an earlier account with the same address also when your app names the new account first.
- When `users` fails while a commission is booked, `processReferralEarn` throws and nothing is saved, so the next try can book it. Before, some of these errors put the referral on hold.
- A reward that waits with the reason `FRAUD_CONFIG_MISSING` is checked again when you reconcile it. New rewards don't get this reason.

The tables stay as they are.
