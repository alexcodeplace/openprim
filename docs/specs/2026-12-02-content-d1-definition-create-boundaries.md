# Native D1 content definition creation

Apps call `createContentType` and `createContentStatus` of `@openprim/content`. On D1 the call runs the batch itself, and the host adds queries of its own through `onChange` instead of preparing guards.

`prepareCreateContentTypeD1` and `prepareCreateContentStatusD1` prepare native D1 writes for the same normalized definitions, code-owned key checks, immutable revision, and scoped operation receipts used by callback creation. Both paths validate the machine key as a string and require a nonblank operation ID of at most 256 characters. The callback API still performs its authorization in the supplied transaction. A D1 host authorizes the target action and key before any registry or receipt read and supplies at least one prepared guard that rechecks its current authorization and policy evidence at commit. Hosts explicitly inject code definitions.

A new contribution guards absence of the current key, immutable history for the key, and the operation ID. The current definition, immutable revision 1, operation receipt, and canonical `dbDefinitionCreated` audit and outbox effects commit in one native batch. A key with retained history remains reserved after deletion. Host effects prepare statements for the supplied event. The host executes the batch and exposes the result only after success.

An exact retry repeats authorization and verifies the committed receipt's kind, state, and exact payload bytes in the batch. It returns the original resolved result and contributes only guards. Different normalized bytes or a different principal and tenant scope conflict. A stale guard aborts the complete batch. The host can prepare again from committed state to distinguish an exact concurrent replay from a conflicting operation or a taken key.

The preparation surface exposes reads and inert statements. It enforces the D1 per-value byte limit and a 50-item contribution ceiling. Hosts additionally account for their complete invocation and any other composed statements. Type and status previews, changes, backup restores, and code-registry reconciliation require their own lifecycle contributions.
