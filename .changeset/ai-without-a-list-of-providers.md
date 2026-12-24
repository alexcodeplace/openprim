---
"@openprim/ai": minor
---

There is no global list of providers any more. Make the adapter with your credentials, and pass it to what uses it.

| Before | After |
|---|---|
| `setAdapterFactories({ 'openai-compat': makeOpenAiCompatAdapter })`, then `getAdapter('openai-compat', { apiKey })` | `openaiCompat(apiKey)` from `@openprim/ai/openai-compat` |
| the same with `anthropic` | `anthropic(apiKey)` from `@openprim/ai/anthropic` |
| `registerGoogleAdapter()` from `@openprim/ai/google`, then `getAdapter('google', { apiKey })` | `google(apiKey)` from `@openprim/ai/google` |
| `setAdapterFactories({ 'vercel-evaluation': makeVercelEvaluationAdapter }, 'evaluate')`, then `getAdapter('vercel-evaluation', { apiKey, models }, 'evaluate')` | `vercelEvaluation({ apiKey, models })` from `@openprim/ai/vercel-evaluation` |
| the same with `systemone-evaluation` | `systemOneEvaluation({ provider, endpoint, apiKey, models })` from `@openprim/ai/systemone-evaluation` |
| the types `AIProvider`, `AIAdapterFactory`, `AIAdapterFactories`, `AIEvaluationProvider`, `AIEvaluationAdapterFactory`, `AIEvaluationAdapterFactories`, `AIOperation` | gone |

When OpenAI-compatible providers or Anthropic can't be reached, their adapters throw a `TransientError` with the reason `network`, as the one for Google does. So `executeWithFallback` asks the next provider. An address or a key that can't be sent is a `FatalError`, and an abort by the caller comes through as it is.
