---
"@openprim/consent": minor
"@openprim/consent-react": minor
---

Cookie consent has packages of its own, without an editor or a database. `@openprim/consent` reads a visitor's choice, and its new `isConsentCurrent` says on the server, too, whether the choice still counts. `@openprim/consent-react` has the banner and `useConsent`. A choice that is stored already still counts, so nobody is asked again.

The banner of `@openprim/consent-react` has changed in three ways. "Accept all" grants only the categories that it shows, and `acceptAll` of `useConsent` takes a list of them. A banner that is opened again starts from the stored choice. And `labels.legend` replaces the text above the checkboxes.
