---
"@openprim/affiliate": minor
"@openprim/affiliate-react": minor
"@openprim/commerce-marketplace": minor
---

**The table `referral_links` has a new column, `disabled_by_admin_at`.** Add it before the new version runs: `pushSchema` of `@openprim/affiliate` does it, and so does `pushProgramsSchema` of `@openprim/commerce-marketplace/programs`. With Drizzle Kit, generate a migration.

| Before | After |
| --- | --- |
| `setProgramLinkActive` switches a link on for its owner in every case | a link that somebody with `affiliate.manage` switched off is switched on again only by somebody with that permission. The owner gets `PROGRAM_FORBIDDEN` |
| `getProgramConversion`, `getPurchaseProgramResults` and `freezeSignupReferralConversion` give everybody the same fields | the buyer gets a `BuyerProgramConversion`, without `beneficiaryUserId`, `nominalMinor`, `creditedMinor`, `reversedMinor`, `accountId` and `creditId`. The partner and `affiliate.manage` get all of them, and with `getPurchaseProgramResults` also `orders.manage` |
| type `ProgramConversion` from these three calls | `ProgramConversionView`, where these six fields are optional |
| `getReferralWelcome` and `issueReferralWelcome` tell the customer `FRAUD_HOLD` or `FRAUD_BLOCK` | the customer gets `bindingState: 'held'`, `incentiveState: 'pending'` and `FRAUD_HOLD` for both, and `referralId: null`. `affiliate.manage` sees which one it is |

- Links that are off now stay off, and count as switched off by their owner. If you switched one off for a partner, call `setProgramLinkActive` with `active: false` once more.
- With `@openprim/affiliate` alone, you set `active` of a link yourself. Set `disabledByAdminAt` too when it wasn't the owner, and look at it before you let the owner switch the link on.
- `@openprim/affiliate-react` takes a held welcome without a `referralId`.
