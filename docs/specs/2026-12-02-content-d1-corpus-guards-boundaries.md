# D1 Content import corpus guards

Start, resume, publish, and published reversal prove the complete destination corpus inside the host's atomic D1 batch. Use the existing compact semantic corpus guard when each serialized evidence binding fits the D1 string limit. Count one compact guard in the package's preflight statement budget. The compact guard compares both exact row membership and section row counts.

Keep the check of the declared scope. The count guard takes its lists as JSON, so it fits any number of rows. If a compact evidence binding exceeds the supported byte limit, use the existing count-and-row guards when each individual binding and the full contribution fit D1 limits. Otherwise fail with typed limit evidence before preparing batch items. A missing or unexpected row, or a changed scoped value, aborts the whole batch.

A batch counts as one query of an invocation and has to end within 30 seconds, so a contribution has at most 900 statements. Starting an import counts the statements of publishing and undoing it, and the size of its journal row, and refuses when they do not fit.

Native resume reuses the current definition and immutable version rows that its destination corpus read already covers. Capture the full staging before-image columns for those rows and leave the existing canonical corpus material intact, so retained plans and journals keep their identities. A mapped key outside the captured type scope or a status whose current row is absent uses the exact scoped before-image lookup, including any retained orphan history.

The native batch also rechecks the full raw before-images for the definitions being staged. This includes current timestamps and ownership metadata that the canonical corpus hash does not encode. A metadata-only change after preparation aborts the batch.

Same-site publication can reuse the exact predicted corpus guard for replacement writes that it completely covers. An in-scope term update, an in-scope entry update, and replacement of that entry's exact assignment set can prepare one statement each. Their final fields, session IDs, exact row and assignment membership, and counts are still re-proved before the session advances. An omitted update or assignment deletion that leaves a different final state must abort the whole batch. Create writes and effects outside these guarded projections retain their existing row checks. PostgreSQL and published reversal retain their existing commands and evidence.

When native resume stages type or status definitions, combine the semantic corpus and raw definition predicates in one assertion when the combined statement fits D1 limits. Both predicates must succeed before any journal or ledger write. If the combined statement exceeds D1 binding limits, retain the separate exact definition guard alongside the supported compact or row-by-row semantic guard and count every statement.

Native publish may read the exact journal row and committed command receipt in the same D1 statement after authorization. Read either independently of the other's existence. Verify conflicting operation evidence, missing journals, exact replay bytes, and the same in-batch guards.
