# @openprim/i18n-translator

## 0.3.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/ai@0.3.3
  - @openprim/db@0.5.5
  - @openprim/i18n-content@0.3.2

## 0.3.0

### Minor Changes

- 5f82b27: These packages export only what an app calls. What the packages use inside is no longer among it.
  
  | Before | After |
  |---|---|
  | `assertCanManageMenus`, `MAX_ITEMS_PER_MENU`, `MAX_MENU_DEPTH`, `MENU_KEY_RE` from `@openprim/menus` | gone. Every call checks the right and the limits itself, and says so with an error |
  | `isMenuConflictError(error)` | `error.name === 'MenuConflictError'`, or `error.publicError.code === 'MENU_CHANGED'` |
  | `normalizeCommentInput`, `assertCanModify`, `assertCanModerate`, `encodeCursor`, `decodeCursor`, `clampLimit` and the types `Keyset`, `ClampLimitOptions` from `@openprim/comments` | gone. Pass the `nextCursor` of a list back as you got it |
  | `MAX_BODY_LEN` from `@openprim/comments` | gone. A comment can have 10,000 characters |
  | `CLASSIFY_TIMEOUT_MS` from `@openprim/comments/moderation` | gone. A moderator has 10 seconds |
  | `CommentNotFoundError`, `CommentSanitizationError`, `CommentModerationConflictError` and the other error classes, and `isCommentError`, from `@openprim/comments/moderation` and `@openprim/comments/moderation/decision` | from `@openprim/comments`, which has `CommentModerationError` now too |
  | `STATUS_VALUES`, `assertFieldKey`, `assertEntityType`, `assertEntityId` from `@openprim/i18n-content` | gone |
  | `pushSchema`, `i18nContentMigrationSql`, `i18nContentD1Sql` from `@openprim/i18n-content/migrate` | from `@openprim/i18n-content` |
  | `isI18nTranslatorError`, `isUnknownLocaleError`, `isSourceUnavailableError`, `isNoAdaptersConfiguredError` from `@openprim/i18n-translator` | look at `error.code`: `UNKNOWN_LOCALE`, `SOURCE_UNAVAILABLE`, `NO_ADAPTERS_CONFIGURED` |
  | `LOCALE_BCP47` from `@openprim/seo/hreflang`, `MAX_IMAGES_PER_URL` from `@openprim/seo/sitemap` | gone. `buildHrefLangs` and `renderUrlSet` use them inside |
- e8044df: The translator uses the AI providers you pass, and it finds by itself what is out of date.
  
  `translateOutdated(db, { source, fallbackChain })` translates again what is out of date, on Postgres and on D1. Call it from a timer. It needs no list from you, no store for what it did, and not the package `@openprim/jobs`. It works on translations that are there already, so use `translateEntity` for a new record. A field that somebody translated by hand is no longer sent to the model.
  
  | Before | After |
  |---|---|
  | `setAdapterFactories({ google: … })`, then `translateEntity(db, { …, modelId })` | `translateEntity(db, { …, fallbackChain: [{ adapter: google(apiKey), model }] })` |
  | `translateTexts({ fallbackChain, modelId })` | the model is in the first entry of `fallbackChain` |
  | `createTranslationWorker({ q, registry, source, idempotencyStore, selectStale })` and `worker.runSweep({ limitPerLocale })`, also from `@openprim/i18n-translator/worker` | `translateOutdated(db, { source, fallbackChain, limit })`, called by your timer or by a handler of `createJobs` |
  | the job `TRANSLATION_SWEEP_JOB` (`i18n.translation.sweep`), `idempotencyKey`, and the types `StaleUnit`, `TranslationWorker`, `TranslationWorkerEnv`, `CreateTranslationWorkerDeps` | gone |
  | `hashSource`, `getEntityTranslationStatus`, `getEntityTranslationStatusFor`, and the types `EntityTranslationStatus`, `GetEntityTranslationStatusArgs`, `GetEntityTranslationStatusForArgs` from `@openprim/i18n-translator` | from `@openprim/i18n-content` |
  
  Saved translations and their hashes stay as they are.
  
  When a provider fails, the older translation stays: `markFailed` no longer empties it, and `getTranslations` and `getTranslationsFor` give it like any outdated one. `inLocale` shows the original in its place, as for every outdated text. A failed row without a text counts as no translation.
  
  `translateOutdated` tries a failed translation again after five minutes and then with growing gaps, at least once a day. It ends early when all providers are down or three records in a row fail. An answer that can't be read, such as HTML or broken JSON, counts as a failure of that provider, and the next one in `fallbackChain` is asked.
  
  The column `translated_at` of a failed row says since when it fails. Update `@openprim/i18n-content` and `@openprim/i18n-translator` together.

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [d0dd3ec]
- Updated dependencies [8695031]
- Updated dependencies [5f82b27]
- Updated dependencies [d306041]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [e8044df]
- Updated dependencies [d59394c]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/db@0.5.0
  - @openprim/ai@0.3.0
  - @openprim/i18n-content@0.3.0

## 0.2.5

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [90e39ce]
- Updated dependencies [4a081aa]
- Updated dependencies [a88d31a]
- Updated dependencies [b30196f]
- Updated dependencies [2e3dd15]
- Updated dependencies [cab5e36]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/jobs@0.5.0
  - @openprim/ai@0.2.4
  - @openprim/i18n-content@0.2.0

## 0.2.4

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/jobs@0.4.0

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.3
  - @openprim/i18n-content@0.1.5

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.2
  - @openprim/db@0.3.2
  - @openprim/i18n-content@0.1.4
  - @openprim/jobs@0.3.2

## 0.2.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/jobs@0.3.1
  - @openprim/ai@0.2.1
  - @openprim/i18n-content@0.1.3

## 0.2.0

### Minor Changes

- 3c593b9: The Google adapter implements `listModels()`: it reads every page of `models.list` (`GET /v1beta/models`, `pageSize=1000`, at most 20 pages) with the key in the `x-goog-api-key` header and returns the models that support `generateContent`, by id without the `models/` prefix, labelled with their display name and `capabilities.generate: true`. When the 20th page still names a next page it rejects with the new `ModelListTruncatedError` (`code: 'model_list_truncated'`, structural guard `isModelListTruncatedError`) instead of returning a partial list. Other failures are typed as for generation (`AuthError` for 401/403 or a malformed key, `QuotaExhaustedError`, `RateLimitError`, `TransientError` for 5xx and network failures, `FatalError` for other statuses, `GenerationResponseError` for a malformed page). An injected `createClient` client may provide `models.list`; without it `listModels()` rejects with `GenerationControlError('unsupported_capability')`.
  
  `@openprim/i18n-translator` adds `translateTexts`: the same prompt and parsing as `translateEntity`, with no storage. The host passes the source texts and its own `fallbackChain` (required; the compatibility default models are never used) and gets every key back as an own property, including keys such as `__proto__`; provider errors are rethrown rather than recorded, and an answer that is not the fields' JSON rejects with `GenerationResponseError`. `translateEntity` reads source fields and parsed translations as own properties only, so a requested `constructor` field the source lacks is skipped rather than translated from `Object.prototype`.
- 2ed560c: Typed AI errors say why a call failed. `AIError` gains an optional `failure: ProviderFailure` (`reason`: `key_invalid`, `permission_denied`, `billing`, `quota`, `rate_limit`, `model_not_found`, `blocked`, `empty`, `truncated`, `invalid_json`, `invalid_response`, `timeout`, `network`, `unavailable`, `bad_request` or `unknown`; and when known the HTTP status, the provider's status word and its machine reason, each a closed value (`PROVIDER_STATUSES`, `PROVIDER_DETAIL_REASONS`, `OTHER` for an unknown one), kept by `providerFailureOf`; never the provider's message, which can repeat the prompt, and never the key). The Google adapter sets it on every error, from Google's error answer: a 402 "prepayment credits are depleted" is `billing`, a 403 `SERVICE_DISABLED` or restricted key is `permission_denied`, a 404 is `model_not_found`, and so on. Error classes, messages and retryability are unchanged. The Google text call `call` now rejects a reply with no text that the safety filters blocked with `GenerationResponseError` (`blocked`) instead of returning empty content. `withTimeout` marks its `TransientError` `timeout`. `translateTexts` says why an answer could not be used: `blocked`, `empty`, `truncated` or `invalid_json`.
- a65a13b: `translateTexts` sends the library's format rules as the system message (only one JSON object, exactly the given field keys with string values, placeholder tokens and line breaks kept; they win over any other instruction), and takes optional `instructions`: host style guidance (the site's domain, its terms, its tone), placed in the user message in a labelled `<style-guidance>` block below the format rules and before the fields. A conflicting instruction cannot change the answer's form, and the parser stays the final check (`GenerationResponseError` for an answer that is not the fields' JSON object). Omitted or blank, no guidance block is sent. Instructions are trimmed and capped at 8,000 characters; longer rejects with a `RangeError` before any request. `translateEntity`'s request is unchanged.

### Patch Changes

- Updated dependencies [3c593b9]
- Updated dependencies [cd02914]
- Updated dependencies [2ed560c]
- Updated dependencies [6b0b58f]
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8d02d45]
- Updated dependencies [ea5991c]
- Updated dependencies [8567d13]
  - @openprim/ai@0.2.0
  - @openprim/db@0.3.0
  - @openprim/jobs@0.3.0
  - @openprim/i18n-content@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [a6d86c2]
- Updated dependencies [a84e4be]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/jobs@0.2.0
  - @openprim/db@0.2.0
  - @openprim/i18n-content@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.10

#### Patch Changes

- Updated dependencies [9e25c85]
  - `ai` (0.6.0)

### 0.1.9

#### Patch Changes

- Updated dependencies [c841ac2]
  - `ai` (0.5.0)

### 0.1.8

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `i18n-content` (0.2.4)
  - `jobs` (0.1.2)

### 0.1.7

#### Patch Changes

- 962c4be: Automated release pipeline canary: exercise generated release PR creation, exact-head CI, unattended guarded merge, canonical OIDC package publishing, Git tag creation, package verification, and bot completion receipt. No runtime behavior changes.

### 0.1.6

#### Patch Changes

- 59c37e1: Release metadata update.
- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `i18n-content` (0.2.3)
  - `jobs` (0.1.1)

### 0.1.5

#### Patch Changes

- 5ba25df: Release-pipeline canary: publish this version through the fully automatic generated-release PR path. No runtime source behavior changes.
- Updated dependencies [095e0bd]
  - `ai` (0.4.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [6fabbe2]
  - `ai` (0.3.0)

### 0.1.3

#### Patch Changes

- Updated dependencies [f1aa475]
  - `ai` (0.2.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [0aefe5a]
- Updated dependencies [5baae38]
- Updated dependencies [85b4586]
  - `jobs` (0.1.0)
  - `ai` (0.1.0)
  - `db` (0.6.1)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)
  - `i18n-content` (0.2.2)
  - `jobs` (0.0.6)

### 0.1.0

#### Minor Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

### 0.0.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `i18n-content` (0.2.1)
  - `jobs` (0.0.5)

### 0.0.2

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [ee63372]
- Updated dependencies [801cad3]
  - `db` (0.4.0)
  - `i18n-content` (0.2.0)
  - `ai` (0.0.2)
  - `jobs` (0.0.4)

### 0.0.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `i18n-content` (0.1.2)
  - `jobs` (0.0.3)
