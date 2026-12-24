---
"@openprim/audit": minor
---

- `recordAudit(tx, event)` saves an entry in your transaction, together with the change that it is about. It throws when it can't, so both are saved, or none. For a batch on D1, `auditStatement(db, event)` gives the query.
- `listAudit(db, { allTenants: true })` says that you want the entries of all customers. Without `tenantId` you got them before, too, and still do. TypeScript now marks a call that says neither as deprecated, so that nobody leaves out `tenantId` by mistake.
