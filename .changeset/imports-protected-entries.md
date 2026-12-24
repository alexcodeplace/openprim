---
"@openprim/content": patch
---

`startImport` with `onConflict: 'replace'` and `importContent` ask for `readProtected` before they replace an entry that has a password here, as `saveEntry` does. `previewImport` lists the right with the others, and `importContent` names the entry in `conflicts`.
