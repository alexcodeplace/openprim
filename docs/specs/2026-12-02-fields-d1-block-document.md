# Native D1 current block document write boundary

The fields package owns the current block document. Retain the validated document brand, registry version, serialized body, immutable definition pins, exact current version, per-entity write authorization, parent revision linkage, and operation receipts used by the callback command.

`setBlockDocument` is the one call for Postgres and D1. On D1, one batch checks the document and the receipt that it read, and writes both. A value that is too large for D1 is refused before anything runs. `together` of `@openprim/db/one-write` saves it in one go with other changes.

Block validation uses the host's optional `FieldsContext.mediaMetadata` resolver for media references in pinned field groups, including nested values. A reference requires trusted metadata and must satisfy the field's existing MIME, byte size, and dimension constraints. Hosts may omit the resolver for documents without non-null media values.

PostgreSQL Block definition changes use the same prospective template graph and pinned document validation as native D1. Preview checks the candidate against the current graph and immutable definitions, including the code blocks the host passes as `codeBlocks`; a template that nests an unpersisted code block needs them at preview as well as at apply. Apply repeats validation inside the definition transaction using the candidate registry before recording the receipt. A template with unavailable media or other invalid values cannot become current.
