# @openprim/ai

More on the package page: [openprim.net/packages/ai](https://openprim.net/packages/ai)

Provider-normalized generation and opt-in structured evaluation.

```sh
npm install @openprim/ai
```

```ts
import { anthropic } from '@openprim/ai/anthropic'

const ai = anthropic(process.env.ANTHROPIC_API_KEY!)
const { content, usage } = await ai.call({
  model: process.env.AI_MODEL!, // the ID of a model that your account can use
  messages: [{ role: 'user', content: 'Write a title for a page about lamps.' }],
})
```

`google(apiKey)` from `@openprim/ai/google` and `openaiCompat(apiKey, { baseUrl })` from `@openprim/ai/openai-compat` have the same `call`.

## Generation and evaluation are different operations

Each provider has its own function that takes your credentials and gives an adapter: `openaiCompat`, `anthropic` and `google` for generation (`AIAdapter`, with `call`), and `vercelEvaluation` and `systemOneEvaluation` for evaluation (`AIEvaluationAdapter`, with `evaluate`). There is no global list of providers: pass the adapter to what uses it.

Public evaluation entrypoints:

- `@openprim/ai/evaluation`: typed Boolean/Choice/Score requests, correlated answers, `prepareEvaluationQuestions`, `prepareEvaluationRequest`, `validateEvaluationAnswers`, `resolveEvaluationLimits`, `EvaluationError`, and structural `isEvaluationError`.
- `@openprim/ai/vercel-evaluation`: `vercelEvaluation` and `VercelEvaluationOptions`. One implementation of generic Vercel HTTP evaluation, independent of the selected model name.
- `@openprim/ai/systemone-evaluation`: `systemOneEvaluation` and `SystemOneEvaluationOptions`. Native System One HTTP and explicit Cloudflare REST transport, sharing one evaluation contract.
- `@openprim/ai/mock`: existing generation double plus `createMockEvaluation` and `MockEvaluationOptions`. Evaluation fixtures use the same validators and deadlines.

## Host wiring

The host owns the provider connection, credentials, exact model catalog, model capabilities, workflow profiles, and calibration. Supply an already-authorized model projection; the adapter does not create a second model store, discover credentials, or assume a default model.

```ts
import type { ModelOption } from '@openprim/ai'
import { vercelEvaluation } from '@openprim/ai/vercel-evaluation'

export async function assess(
  apiKey: string,
  models: ModelOption[],
  selectedModel: string,
  text: string,
  signal?: AbortSignal,
) {
  const evaluator = vercelEvaluation({ apiKey, models })
  return evaluator.evaluate({
    model: selectedModel,
    state: { text },
    questions: {
      route: {
        type: 'choice',
        instructions: 'Choose the appropriate route for the supplied text.',
        criteria: { review: 'Needs review', archive: 'Can be archived' },
      },
    },
    timeoutMs: 1_000,
    signal,
  })
}
```

A model descriptor has `capabilities.evaluate` with `protocol: 'vercel-evaluation'`, `semantics: 'probability-distributions-v1'`, supported `primitives`, and optional positive integer `maxQuestions`, `maxChoiceOptions`, `maxScoreLevels`. Unknown IDs or insufficient capability fail before dispatch. A Boolean-only model cannot answer a Score. Compatible models share this transport, but model-dependent thresholds and calibration do not transfer automatically.

## Boundary behavior

State and instructions accept JSON strings, objects or arrays. Unsupported values, getters/toJSON, cycles, sparse arrays, duplicate decoded response keys and excessive size/depth are rejected. Requests are snapshotted before awaiting I/O. Answer keys/types and complete probability distributions must match the question pack. Choice is a maximum-probability option; Score is the expected zero-based rubric index. No distribution or confidence is invented. Missing diagnostic confidence or incomplete token usage remains `null`. Usage contains only raw token counts, never provider cost or host accounting.

The Vercel endpoint is fixed. Only explicit `gateway.only` and `gateway.zeroDataRetention` restrictions are accepted; no arbitrary endpoint or fallback list. One invocation performs at most one POST. Deadline/caller cancellation abort actual I/O and cover body consumption, not only response headers. Model mismatches and observed fallback routing are rejected. The adapter does not retry, repair JSON with an LLM, apply moderation/editorial thresholds, or mutate domain state.

Use `isEvaluationError` rather than cross-package `instanceof`. `code`, `retryable`, `submission`, `httpStatus` and `retryAfterMs` are safe diagnostics; raw provider messages, response bodies and credentials are excluded. `possibly_sent` does not imply an unbilled request. Retryability is a hint for the host's durable recovery policy, not an automatic retry or a domain verdict.

## Verification

Co-located tests cover public behavior, invalid inputs, two synthetic model identities, capability rejection, cancellation and no-fallback semantics.

## System One and Cloudflare REST

The System One adapter normalizes portable `boolean` questions to native `noul`; Choice/Score remain distribution-valued. Construct it with explicit `provider`, full HTTPS `endpoint`, `apiKey`, admitted `models`, and optional `limits`. The optional second factory argument is an injected fetch implementation for controlled transport/testing. No model/provider is chosen implicitly.

`transport: 'native'` (default) requires an endpoint ending `/v1/systemone` and a direct decision response. `transport: 'cloudflare-rest'` requires a canonical `/client/v4/accounts/<32-hex-account>/ai/run/<namespaced-model>` endpoint and exactly one admitted model matching its final path segment. The model remains in the request body. This mode checks the outer `success: true`, empty `errors`, and object `result` before normalizing answers. Failed or incomplete wrappers are rejected; native mode does not guess or unwrap them. This follows the complete response in Cloudflare's Workers AI REST guide, not an inference from the abbreviated generic API summary.

Cloudflare mode rejects more than 64 questions or incompatible question IDs before I/O. Model descriptor limits are additional restrictions. Both modes enforce the same selected-model correlation, bounded body/JSON/answers, at-most-one request, no-follow redirects and cancellation. Usage is raw complete token counts or null; a timeout never promises that remote computation or billing was reversed.

Use `prepareEvaluationQuestions(questions, limits?)` to validate and detach a policy without fabricating a model descriptor or sending a request. Instructions must be nonblank text or nonempty structured JSON; supplied Boolean meanings and Score rubric levels follow the same rule. The mock requires an explicit response callback. Returning undefined after a script is exhausted, missing question answers, or mismatched keys fails validation instead of manufacturing a successful decision.

See `@openprim/comments/moderation/decision` for an example integration. Generic comments imports remain independent of AI runtime.


### Generation controls and completion metadata

Generation requests may include `signal?: AbortSignal` and `deadlineMs?: number`
(an absolute Unix epoch time in milliseconds). Admit them through
`assertGenerationCapabilities(adapter, request)`; adapters without explicit
`supportsCancellation` or `supportsDeadline` fail with a typed
`GenerationControlError`. Built-in generation adapters enforce admission before
provider I/O. Google supports both controls, aborts its HTTP request and refuses
responses arriving after the deadline. Cancellation is client-side: it does not
prove that the provider stopped computing or billing. A host must retain its
ambiguous submitted-work reservation until its own settlement/reconciliation.

The optional `AIAdapter.callWithMetadata` returns `AIGenerationResponse`.
Its `usage` is raw token counts or `null`; `metadata.usageStatus` distinguishes
reported counts (including explicitly reported zero) from unknown usage.
The existing `call` response type is unchanged; Google throws a typed safe
error when it cannot supply its required usage.

`model` remains the configured selector. `metadata.providerModelVersion` and
`metadata.responseId` contain provider-reported values or `null`, never an echo
of that selector. Candidate count, selected array index, finish reason, prompt
block reason and candidate block status are preserved. Google selects content
only when exactly one candidate supplies complete text parts; it never uses
the SDK convenience text to merge or substitute ambiguous candidate content.
Absent or empty safety ratings and any missing/non-Boolean `blocked` value are
unknown; only explicitly supplied complete Boolean ratings can attest to no block.
An explicitly supplied `blocked: true` is preserved even with other incomplete ratings.
`candidateBlockMetadataStatus` distinguishes `absent`, `reported` and `malformed`
block metadata so hosts cannot treat malformed input as ordinary omission.
Google throws `GenerationResponseError` for malformed present response fields,
with safe `code: invalid_response` and `submissionStatus: response_received`.
Only an occurrence from the selected qualified adapter after a resolved HTTP response
establishes completed-response evidence; a standalone pure-mapper error is not
transport proof. This permits separate concurrency completion while unknown
billing evidence continues to retain the conservative cost reservation.
Network rejection and control failures carry no completed-response proof.
The raw metadata does not invent a false Boolean from a provider's protocol default;
any protocol-semantic derivation of admission belongs to the host's approved policy.

The Google adapter uses the official generateContent REST API through native fetch;
no Google SDK is required. It sends the key in a header to the fixed Google origin through
`@openprim/util/outbound-fetch` (`redirect: 'manual'`, which Cloudflare Workers accept where they
refuse `'error'`), refuses any redirect answer with `FatalError` without following it, and performs one
request without retry/fallback. An HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or the
message "API key not valid") is an `AuthError`. Every error carries `failure` (`ProviderFailure`): why it failed (`key_invalid`,
`permission_denied`, `billing`, `quota`, `rate_limit`, `model_not_found`, `blocked`, `invalid_response` and more), the HTTP status,
Google's status word and `ErrorInfo` reason, each from a closed list (`PROVIDER_STATUSES`, `PROVIDER_DETAIL_REASONS`, else
`OTHER`), never Google's message, which can repeat the prompt, and never the key (`providerFailureOf`); the
class still follows the HTTP status. The rules are in `docs/specs/2026-12-11-ai-provider-failure-reasons.md`. The text call
`call` rejects a reply with no text that the safety filters blocked (`GenerationResponseError`, `blocked`). The adapter is also tested inside workerd. Response bodies
are bounded at 16 MiB. The HTTP conformance fixture exercises the actual default
transport with fake network, including cancellation during mapping/body reads,
deadline expiry, response overflow, error sanitization and option mapping.
The optional structural client seam remains available for controlled consumer tests.

`listModels()` on the Google adapter reads `GET /v1beta/models` on the same origin with the
key in a header, `pageSize=1000`, following `nextPageToken` for at most 20 pages, and returns
the models whose `supportedGenerationMethods` include `generateContent`. When the 20th page
still names a next page it rejects with `ModelListTruncatedError` (guard
`isModelListTruncatedError`) rather than return a partial list. Its other errors, the
filtering and the label rule are in `docs/specs/2026-12-10-ai-google-model-list-boundaries.md`.
Each model carries `output` (`'text' | 'image' | 'audio' | 'other' | 'unknown'`) and
`systemInstruction` (`'yes' | 'no' | 'unknown'`), set best effort by `classifyGoogleModel` from rules on
its id, display name and description (TTS, image, live audio, robotics, computer-use and decision models
are not text; Gemma refuses a system instruction; a model with no evidence is unknown on both counts).

The adapters never retry. When a provider can't be reached (an unknown host, a refused or lost connection, a time limit of the network),
the three generation adapters throw a `TransientError` with the reason `network`, so `executeWithFallback` asks the next one. An abort by
the caller is not such a failure, and ends the call. A Google failure's `retryAfterMs` is the wait Google asked for (its `RetryInfo` `retryDelay`,
else a `Retry-After` header). A host that wants another try before it reports a failure wraps the adapter with
`withRetry(adapter, { budgetMs })`, or runs its own call through `callWithRetry`. Only a passing failure is tried again, by
its `failure.reason` (`failureReasonOf`, `isTransientFailure`): `unavailable`, `network` and `timeout` always, `quota`
and `rate_limit` only when `retryAfterMs` is at most `maxRetryAfterMs` (5 s by default); never billing (a 429 that names
prepaid credits included), a refused key, denied access, a missing model, a blocked or unusable reply or a bad request, and
never an error that is not an `AIError`. The waits back off exponentially with equal jitter (`baseDelayMs` 500, doubling,
at most `maxDelayMs` 4 000; the provider's own wait when it gave one), all inside one `budgetMs`; each try gets the time
left (as `deadlineMs` too when the adapter supports deadlines, so the request is aborted). Immediately before every try,
the first included, the cancel (`signal`; `withRetry` uses the request's) and the time left are checked: a cancelled caller
gets `GenerationControlError('canceled')`, and with less than `minAttemptMs` (1 000) left no try starts, so a zero budget
makes no call (`GenerationControlError('deadline_exceeded')`, or the last failure after a try). A wait starts only when a try
still fits after it, the cancel ends it at once, and a wait that runs long is caught by the check after it. The caller's
deadline (`RetryPolicy.deadlineMs`, or the request's `deadlineMs` through `withRetry`) bounds the whole operation with the
budget, the earlier of the two: no try starts after it, no wait runs past it, and every try's own time ends by it. A
`withRetry` adapter takes a deadline whatever the inner adapter does (an inner one without deadlines never sees it). The
last failure is thrown as it was.
The strict match `listModels({ output: 'text', systemInstruction: 'yes' })` returns only models known to
output text and take a system message, never an unknown one; with no options the list is unchanged.
`metadata.billingUsage` preserves bounded allowlisted provider token counts for
prompt, completion, thoughts, total, cached content and tool-use prompt tokens.
Only explicitly supplied nonnegative safe integers are retained; missing counts
are absent, never zero. Malformed present counts fail the sanitized
`invalid_response` contract rather than silently losing billing evidence.
Reported modality detail groups are retained for prompt, completion, cached
content and tool-use prompt counts, bounded at 32 entries per group, 64 characters
per modality and nonnegative safe integer counts. Missing fields in a valid entry
remain null; missing groups remain absent. Malformed or oversized present detail
groups also fail `invalid_response`. Its `completeness` remains `unknown`
because the module does not own configured host pricing. `usageStatus: reported`
only describes prompt/completion presence and never permits full cost settlement.
The host retains its full ambiguous reservation until applicable billing is
established with pricing/provider provenance; reconciliation is append-only.

Consequential consumers must use the rich path and validate completion facts:
one selected candidate, normal `STOP`, no prompt or candidate block, complete
whole-response content, and their own closed schema. Parseable JSON does not
make `MAX_TOKENS`, missing/unknown finish reasons, safety blocks or multiple
candidates admissible. The host owns that policy and all effects. Do not use
`executeWithFallback` for moderation decisions.

The canonical AI typecheck also builds the package and runs `tests/check-packed-consumer.mjs`: an isolated npm tarball is extracted, the checked-in public consumer compiles with strict NodeNext settings, and its runtime assertions execute without provider network calls. Present malformed candidate or prompt safety ratings and explicit prompt safety blocking fail with sanitized `invalid_response`; array-valued ratings are never treated as omitted metadata.
