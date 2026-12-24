---
"@openprim/i18n-translator": minor
"@openprim/i18n-content": minor
---

The translator uses the AI providers you pass, and it finds by itself what is out of date.

`translateOutdated(db, { source, fallbackChain })` translates again what is out of date, on Postgres and on D1. Call it from a timer. It needs no list from you, no store for what it did, and not the package `@openprim/jobs`. It works on translations that are there already, so use `translateEntity` for a new record. A field that somebody translated by hand is no longer sent to the model.

| Before | After |
|---|---|
| `setAdapterFactories({ google: … })`, then `translateEntity(db, { …, modelId })` | `translateEntity(db, { …, fallbackChain: [{ adapter: makeGoogleAdapter({ apiKey }), model }] })` |
| `translateTexts({ fallbackChain, modelId })` | the model is in the first entry of `fallbackChain` |
| `createTranslationWorker({ q, registry, source, idempotencyStore, selectStale })` and `worker.runSweep({ limitPerLocale })`, also from `@openprim/i18n-translator/worker` | `translateOutdated(db, { source, fallbackChain, limit })`, called by your timer or by a handler of `createJobs` |
| the job `TRANSLATION_SWEEP_JOB` (`i18n.translation.sweep`), `idempotencyKey`, and the types `StaleUnit`, `TranslationWorker`, `TranslationWorkerEnv`, `CreateTranslationWorkerDeps` | gone |
| `hashSource`, `getEntityTranslationStatus`, `getEntityTranslationStatusFor`, and the types `EntityTranslationStatus`, `GetEntityTranslationStatusArgs`, `GetEntityTranslationStatusForArgs` from `@openprim/i18n-translator` | from `@openprim/i18n-content` |

Saved translations and their hashes stay as they are.
