# @openprim/comments

More on the package page: [openprim.net/packages/comments](https://openprim.net/packages/comments)

Host-pluggable threaded comments with a provider-free moderation seam and an opt-in decision-model bridge.

## Entrypoints

The root exports the store, schema, types and typed errors. `@openprim/comments/moderation` exports generic `CommentModerator`, `postModerated`, `moderate`, `CommentModerationControl`, and typed errors. Neither entry imports AI runtime. `@openprim/comments/moderation/decision` exports `decisionModerator` and `CommentDecisionModeratorOptions`; only this entry composes `@openprim/ai/evaluation`.

The decision bridge replaces the pre-1.0 `AiClassifyClient` and `aiModerator` exports. Existing custom rules-based moderators remain valid and do not need AI. One-argument classify implementations continue to work; a second optional control argument supplies cancellation and the classification deadline.

## Tables and databases

Pass any PostgreSQL client of `@openprim/db`, a transaction of one, or a D1 client. `pushSchema(db)` creates the table on both. For migration files, `commentsTableSql()` gives the SQL for PostgreSQL and `commentsD1Sql()` the statements for D1.

To limit reads and changes to some comments, for example those of one tenant, pass `{ scope }` as the last argument: a trusted Drizzle SQL condition over the comments table. `post` applies it to the parent comment, so check the target of a new comment yourself.

When you delete a record, `removeTarget(db, target, moderator)` deletes its comments. `list` and `listForModeration` also give the `total` with `{ withTotal: true }`.

## Scoped aggregate reads

`countCommentsByTargets(db, targets, actor, { scope })` reads up to 100 exact target pairs in one query. Look up each result with `commentAggregateKey(target)`. Missing and scope-denied targets both return zero counts. Published comments count for every actor, and pending comments count for moderators.

Build `scope` on the server as a trusted Drizzle SQL predicate over the comments table using the host's target-access rules. The predicate applies before grouping. To sort targets by comment count, use `buildCommentAggregateSubquery(targetType, actor, { scope })` as a left join in the host's authorized target query. Join its `target_id` to the target ID, coalesce missing counts to zero, then order and paginate. Return only rows authorized by the target query.

## Bind host policy explicitly

```ts
import type { AIEvaluationAdapter, EvaluationQuestion } from '@openprim/ai/evaluation'
import { decisionModerator } from '@openprim/comments/moderation/decision'

export function wireModerator(
  adapter: AIEvaluationAdapter,
  model: string,
  question: Extract<EvaluationQuestion, { type: 'boolean' }>,
  redactBody: (body: string) => string,
  threshold: number,
  timeoutMs: number,
) {
  return decisionModerator(adapter, { model, question, redactBody, threshold, timeoutMs })
}
```

The question must ask whether the supplied body is spam: affirmative probability at or above threshold means spam, otherwise published. The host owns the actual spam policy, admitted model, privacy rules and calibration. A missing/empty question, invalid threshold, absent redactor or invalid deadline fails at construction. Threshold defaults to 0.5 only when omitted; the module does not claim that this value is calibrated for an application.

`redactBody` is required trusted host anonymization, not an optional logging hook. It receives only the body. Its output must be nonempty and bounded and cannot still contain an exact known author name, email, URL, user ID or target ID (case-insensitive). Only `{body: redactedBody}` and one prepared question are sent to the adapter. There is no fallback to raw text, and author/target objects never leave. Unknown private data in arbitrary prose requires the host's domain-appropriate redactor; this is not a universal PII detector. Literal checks apply even to short identifiers, so a host may need to pseudonymize them.

The bridge uses the same public answer validator for custom and packaged adapters. Wrong model, missing/extra answers, nonnumeric/nonfinite/out-of-range probabilities cannot silently auto-publish. A direct bridge call has its configured bound and forwards cancellation to evaluation. The generic moderation path applies its own 10-second ceiling as well. Cancellation stops local work and I/O where supported, not necessarily provider-side billing.

## Posting versus reclassification

`postModerated(db, input, actor, sanitize, moderator)` treats the trusted classifier as separate status authority. The poster need not be a moderator. Input validation, author/target snapshots, parent/thread integrity and the mandatory sanitizer still apply. Classification failure, timeout or malformed verdict stores pending for human review. Structured failure logging includes only a fixed code, not provider errors or comment content.

`moderate(db, id, moderator, actor)` requires `actor.canModerate`. Classification failure becomes `CommentModerationError` and leaves the existing status unchanged. A successful verdict is applied only if the row still matches the exact reviewed snapshot, including its immutable sequence. An in-flight edit, trash, tombstone, delete or row recreation therefore raises `CommentModerationConflictError` (`COMMENT_MODERATION_CONFLICT`) rather than publishing unreviewed content. No transaction is held across the provider call. The module does not automatically retry a stale verdict; the caller may show the new row for another explicit review.

Use structural `isCommentError` across installed package copies. Public `post` retains its original actor-gated initialStatus contract; the moderation helpers do not weaken that gate. No database migration is needed for the new bridge or snapshot-conditional status update.

## Contract examples and verification

`src/moderation-decision.test.ts` covers policy, privacy, malformed responses, deadlines and fake-provider behavior. `src/moderation-hardening.test.ts` exercises real PGlite interleavings, mutable callers and classifier failures. `tools/bundle-check-decision.mjs` enforces generic-entry isolation. Live model quality and calibration require separate application acceptance; synthetic transport fixtures do not establish either.
