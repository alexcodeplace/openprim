# Content transfer revision metadata

Full native content revisions contain the canonical boolean `passwordProtected` marker. Native transfer must preserve this bit in full revision snapshots and in internal destination before-images for planning, rollback, and reversal. The marker carries only historical state. It grants no authority and import never creates, changes, or restores a password credential from it. An exported entry says `passwordProtected: true` when it has a password, and never holds the credential. Import cannot set that password, so the entry comes back private, unless the entry it replaces has one here.

The structural password-key guard continues to reject password and credential keys recursively. Its single metadata exception is the exact case-sensitive key `passwordProtected` with a boolean value. An alternate spelling, string, number, object, or null under that key remains invalid. Other password and credential keys, including nested keys, remain invalid. No SQL query reads credential hashes into either interchange or before-images.

Retain existing revision IDs, sequences, editable preimages, and marker values. Continue using the existing deterministic mapping when an incoming revision ID collides. Preserve linked fields and existing transaction and authorization seams. Apply the same structural rule when canonicalizing callback and D1 import evidence.

Callback reversal accepts valid timestamps from retained database before-images and normalizes them to the same instant. Incoming interchange timestamps still require canonical ISO bytes. A malformed retained timestamp fails as an integrity error.
