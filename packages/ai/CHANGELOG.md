# @openprim/ai

## 0.2.4

### Patch Changes

- 4a081aa: `@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.
  
  - **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before.
  - With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
  - An event that went out is reported as `sent`, also when `mark` fails afterwards. You find a warning in the log then, without the recipient.
  
  `@openprim/tenancy`:
  
  - Whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more.
  - `createTenant` throws for an empty `ownerId`, in that store and in `dbTenants`.
  - If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member and refuse an empty `ownerId`, and put a unique index on the slug.
  
  `@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted. The README says which addresses `outboundFetch` is for.
  
  `@openprim/ai` and `@openprim/mail`: the Google and Resend adapters don't call a request that can not be sent temporary, so it is not tried again.

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.2.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.

## 0.2.0

### Minor Changes

- 3c593b9: The Google adapter implements `listModels()`: it reads every page of `models.list` (`GET /v1beta/models`, `pageSize=1000`, at most 20 pages) with the key in the `x-goog-api-key` header and returns the models that support `generateContent`, by id without the `models/` prefix, labelled with their display name and `capabilities.generate: true`. When the 20th page still names a next page it rejects with the new `ModelListTruncatedError` (`code: 'model_list_truncated'`, structural guard `isModelListTruncatedError`) instead of returning a partial list. Other failures are typed as for generation (`AuthError` for 401/403 or a malformed key, `QuotaExhaustedError`, `RateLimitError`, `TransientError` for 5xx and network failures, `FatalError` for other statuses, `GenerationResponseError` for a malformed page). An injected `createClient` client may provide `models.list`; without it `listModels()` rejects with `GenerationControlError('unsupported_capability')`.
  
  `@openprim/i18n-translator` adds `translateTexts`: the same prompt and parsing as `translateEntity`, with no storage. The host passes the source texts and its own `fallbackChain` (required; the compatibility default models are never used) and gets every key back as an own property, including keys such as `__proto__`; provider errors are rethrown rather than recorded, and an answer that is not the fields' JSON rejects with `GenerationResponseError`. `translateEntity` reads source fields and parsed translations as own properties only, so a requested `constructor` field the source lacks is skipped rather than translated from `Object.prototype`.
- cd02914: `ModelOption` gains optional `output` (`ModelOutput`: `'text' | 'image' | 'audio' | 'other' | 'unknown'`) and `systemInstruction` (`ModelCapability`: `'yes' | 'no' | 'unknown'`) fields, and `AIAdapter.listModels` takes optional `ListModelsOptions` (`{ output?, systemInstruction? }`), each field a filter. The Google adapter sets both fields on every model with the new `classifyGoogleModel({ id, displayName, description })` (exported from `@openprim/ai/google`). It is best effort, from rules on the id and display name read as words: `tts`, `audio`, `live` → audio; `image`, `imagen`, `nano-banana` → image; `robotics`, `computer-use`, video families, `embedding`, `transcribe`, `decision` → other; the `gemini`, `gemma` and `learnlm` families → text. Description phrases that name an output count too (read up to 2000 characters on both paths). A model with no evidence is `'unknown'` on both counts, never text. `systemInstruction` is `'no'` for Gemma, `'yes'` for Gemini and LearnLM text models, and `'unknown'` otherwise. The strict match `listModels({ output: 'text', systemInstruction: 'yes' })` returns only known text models that take a system instruction and excludes unknown ones. Without options the list holds the same models as before, each now with the two extra fields, so a consumer comparing whole objects sees them.
- 2ed560c: Typed AI errors say why a call failed. `AIError` gains an optional `failure: ProviderFailure` (`reason`: `key_invalid`, `permission_denied`, `billing`, `quota`, `rate_limit`, `model_not_found`, `blocked`, `empty`, `truncated`, `invalid_json`, `invalid_response`, `timeout`, `network`, `unavailable`, `bad_request` or `unknown`; and when known the HTTP status, the provider's status word and its machine reason, each a closed value (`PROVIDER_STATUSES`, `PROVIDER_DETAIL_REASONS`, `OTHER` for an unknown one), kept by `providerFailureOf`; never the provider's message, which can repeat the prompt, and never the key). The Google adapter sets it on every error, from Google's error answer: a 402 "prepayment credits are depleted" is `billing`, a 403 `SERVICE_DISABLED` or restricted key is `permission_denied`, a 404 is `model_not_found`, and so on. Error classes, messages and retryability are unchanged. The Google text call `call` now rejects a reply with no text that the safety filters blocked with `GenerationResponseError` (`blocked`) instead of returning empty content. `withTimeout` marks its `TransientError` `timeout`. `translateTexts` says why an answer could not be used: `blocked`, `empty`, `truncated` or `invalid_json`.
- 6b0b58f: `withRetry` / `callWithRetry` try a passing failure again (`unavailable`, `network`, `timeout`; `quota` and `rate_limit` when the provider asked for a short wait) within one budget. Before every try, the first included, the cancel (`RetryPolicy.signal`, or the request's `signal` through `withRetry`) and the time left are checked: no call starts once the caller has cancelled or less than `minAttemptMs` is left, so a zero budget makes no call. The wait between tries is cancellable and is checked again after it ends. Google failures carry `retryAfterMs`, the wait Google asked for. The caller's deadline (`RetryPolicy.deadlineMs`, or the request's `deadlineMs` through `withRetry`) bounds the whole operation with the budget, the earlier of the two; a `withRetry` adapter supports deadlines whatever the inner adapter does.

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.6.0

#### Minor Changes

- 9e25c85: Add opt-in JSON generation capability admission and Google MIME mapping, with sanitized invalid-JSON response rejection. Host schema validation remains separate.

### 0.5.0

#### Minor Changes

- c841ac2: Use the official Google generateContent REST API inside the existing AI adapter without a Google SDK peer. Preserve text/image mapping, rich response validation, cancellation, deadlines and sanitized errors, with one bounded HTTP request and offline transport conformance tests.

### 0.4.0

#### Minor Changes

- 095e0bd: Add optional generation cancellation/deadlines and a rich response operation with truthful completion, safety, model provenance and nullable usage metadata. Preserve legacy call types, reject unknown legacy usage safely, and retain raw reasoning, total, cache and tool token observations without claiming billing completeness.
  
  Qualify the Google generation adapter against the real `@google/genai@2.18.0` transport and pin that peer version to enforce cancellation across asynchronous preprocessing. Earlier SDK versions must be upgraded before using these generation controls.

### 0.3.0

#### Minor Changes

- 6fabbe2: Harden shared evaluation policy and explicit Cloudflare REST transport. Add the privacy-safe comments decision bridge, bounded classifier control and atomic snapshot reclassification. Remove the pre-1.0 AiClassifyClient/aiModerator exports in favor of the shared evaluation adapter.

### 0.2.1

#### Patch Changes

- 867edd1: Use portable manual redirect handling for native System One and Vercel evaluation requests. Redirect responses remain typed nonretryable failures, with body cancellation and no credential forwarding or hidden second request.

### 0.2.0

#### Minor Changes

- f1aa475: Add a model-independent native System One evaluation adapter with Noul normalization, explicit trusted host configuration and shared bounded response/cancellation machinery. Model admission, credentials, quotas and funding remain host-owned.

### 0.1.0

#### Minor Changes

- 85b4586: Add model-independent structured evaluation contracts, strict bounded input/result validation, capability metadata and operation-aware dispatch through the existing adapter registry. Keep generation and evaluation separate, with raw token-only usage.
  
  Provide a single model-independent Vercel evaluation protocol adapter and an evaluation double through the existing mock subpath. Validate full probability distributions, preserve missing confidence/usage, reject fallback routing, and abort the real transport on cancellation or deadline without automatic retries.

### 0.0.2

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
