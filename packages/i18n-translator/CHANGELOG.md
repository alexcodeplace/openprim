# @openprim/i18n-translator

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
