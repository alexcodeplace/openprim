# Native D1 Options Page definitions

Apps call `createOptionsPage` and `updateOptionsPage` of `@openprim/fields`. On D1 the call runs the batch itself, and the host adds queries of its own through `onChange` instead of preparing guards.

Fields owns Options Page normalization, hierarchy validation, current definitions, immutable revisions and operation receipts. The builders take an executor and preparer and return a native contribution for a host-owned D1 batch. The existing PostgreSQL callback entry points and receipt compatibility remain available.

The builders validate request shape, immutable keys, expected versions and bounded operation IDs. They authorize `manageDefinitions` for the supplied key before reading definitions or history. Creation requires the proposed page's manage capability. Update and replay require the current page's manage capability. Effective code keys cannot be changed. The host supplies a bounded, nonempty prepared authority contribution for the actor and any persisted code-registry authority.

Creation validates the new page against the active merged code and database hierarchy. Update validates the replacement in that hierarchy, compares the expected current version, and preserves activity and shadow state. A no-op update records a receipt at the current definition revision. A changed update advances the definition and immutable revision. The package guards the exact database hierarchy snapshot used to validate an operation, the applicable immutable current revision and the absence of an operation receipt. Hierarchy snapshots that exceed one D1 bound value fail before effects. Races, access changes, collisions and late batch failures leave no partial row, revision or receipt.

Native receipts are scoped by the Fields principal and bind the canonical creation definition or exact normalized update request. They record the committed page version, immutable revision, hash, activity and shadow coordinates. Exact replay returns the recorded page after rechecking current authority and fencing the exact receipt, current page and retained immutable revision. Changed request or scope conflicts. Missing or inconsistent retained definition evidence fails closed. Later authorized updates leave earlier receipts replayable.

The PostgreSQL callback distinguishes an omitted patch field from an explicitly cleared optional field. Its receipt hash includes the sorted names of cleared fields only when the patch requests a clear. Existing update requests without a clear keep their prior hash and receipts.
