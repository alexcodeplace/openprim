# Complete Options Page backup projection

Apps call `exportFieldsBackup` of `@openprim/fields` with `{ kind: 'optionsPage', key }`. On PostgreSQL the call opens the transaction itself.

`exportOptionsPageBackup` prepares the typed Fields backup payload for one authorized, active database Options Page. Authorize definition management, the current page manage capability, read access and audited options migration before returning data. The reader selects the same visible values and revisions as native deactivation. Staged imports stay hidden. The adopter provides a PostgreSQL transaction or verifies the D1 reads within the same batch that writes the backup.

The projection has the current page definition, each current group value pinned to its immutable definition, and every revision and autosave. Preserve version coordinates, parent and autosave identifiers, kind, retention class, creator, time and source version. Use the existing value decoder and revision redaction rules. Reject unavailable immutable definitions, unaudited scope, malformed data or redactions that would make the backup incomplete. The ordinary transfer manifest retains its existing revision-only contract.
