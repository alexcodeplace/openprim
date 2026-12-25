# @openprim/consent-react

## 0.1.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/consent@0.1.1

## 0.1.0

### Minor Changes

- c4871ad: Cookie consent has packages of its own, without an editor or a database. `@openprim/consent` reads a visitor's choice, and its new `isConsentCurrent` says on the server, too, whether the choice still counts. `@openprim/consent-react` has the banner and `useConsent`. A choice that is stored already still counts, so nobody is asked again.
  
  The banner of `@openprim/consent-react` has changed in three ways. "Accept all" grants only the categories that it shows, and `acceptAll` of `useConsent` takes a list of them. A banner that is opened again starts from the stored choice. And `labels.legend` replaces the text above the checkboxes.

### Patch Changes

- Updated dependencies [c4871ad]
  - @openprim/consent@0.1.0
