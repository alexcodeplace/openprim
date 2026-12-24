# D1 Content import corpus guards

Start, resume, publish, and published reversal prove the complete destination corpus inside the host's atomic D1 batch. The guard compares the number of rows of each section, and looks up each expected row by its primary key to compare it as a whole. Its work grows with the number of rows, not with its square. It is one statement when every section fits one bound value. Count it in the package's preflight statement budget.

Keep the check of the declared scope. When the rows of a section have more than 1 MB, they go into several statements of up to 1 MB each, with one more statement for the numbers of rows. A single longer row has a statement of its own. A row above the limit of a D1 value fails with typed limit evidence before preparing batch items. Do not compare `updated_at` or a version instead: terms and assignments have none, and an archive import can keep the date of an entry. A missing or unexpected row, or a changed scoped value, aborts the whole batch.

A batch counts as one query of an invocation and has to end within 30 seconds, so a contribution has at most 900 statements. Starting an import builds the statements of publishing and undoing it to count them, and refuses when they, its journal row or one of its items do not fit.

The journal row keeps the session and the plan. Each staged batch is a row of its own in `content_lifecycle_journal`, under `<import id>:batch:<n>`, and has as many items as fit one row. Reading the ledger also takes batches from the journal row, where imports from before have them and PostgreSQL still does.

Publishing and undoing write neighbouring rows of the same kind with one statement from a JSON list, in the order of the file, and check how many rows it changed. Terms are deleted one level at a time, because one with others below it cannot go.

Native resume reuses the current definition and immutable version rows that its destination corpus read already covers. Capture the full staging before-image columns for those rows and leave the existing canonical corpus material intact, so retained plans and journals keep their identities. A mapped key outside the captured type scope or a status whose current row is absent uses the exact scoped before-image lookup, including any retained orphan history.

The native batch also rechecks the full raw before-images for the definitions being staged. This includes current timestamps and ownership metadata that the canonical corpus hash does not encode. A metadata-only change after preparation aborts the batch.

Every update and deletion of a publication or an undo is followed by a check of the number of rows it changed, and the predicted corpus guard proves the final state before the session advances. An omitted update or assignment deletion must abort the whole batch. PostgreSQL retains its existing commands and evidence.

When native resume stages type or status definitions, combine the semantic corpus and raw definition predicates in one assertion when the combined statement fits D1 limits. Both predicates must succeed before any journal or ledger write. If the combined statement exceeds D1 binding limits, retain the separate exact definition guard alongside the statements of the semantic guard and count every statement.

Native publish may read the exact journal row and committed command receipt in the same D1 statement after authorization. Read either independently of the other's existence. Verify conflicting operation evidence, missing journals, exact replay bytes, and the same in-batch guards.
