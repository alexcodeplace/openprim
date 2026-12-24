---
"@openprim/tenancy": minor
---

**Invitations by email**, in `@openprim/tenancy/invitations`:

```ts
const invitations = createInvitations({ db, roles, manage: 'members:manage', rateLimit, send })
await invitations.invite(actor, { email: 'dan@example.com', roleKey: 'viewer' })
await invitations.accept(secret, { userId, email }) // the user who is signed in
```

- The link works once and ends after 7 days. It is for the address that was invited, unless you say otherwise, and it signs nobody in.
- You can list the open ones, take one back and send it again. Your `send` is called once for each, and again when it failed or took longer than a minute.
- It works as long as the one who invited is an active member who may give the role. Otherwise somebody else can send it again.
- The limit counts for each person, whatever team they invite to. `alsoSave` saves an entry in your log together with the change.
- It has a table of its own. An app without invitations needs no migration.

**The page of a team**, in `@openprim/tenancy/members`: `createMembers` lists the members with the names that your app looks up, gives the teams of a user, and changes, removes and freezes members. Nobody gives a role that can do more than they can themselves. `handOver` makes another member the owner, and the one before gets another role or leaves, in one step. `alsoSave` saves an entry in your log together with every change.

**Only as many members as the plan allows:** `beforeJoin`, for `createInvitations` and `createMembers`, runs in the transaction that makes somebody an active member, and refuses with your own error. Two people can't take the last seat.

**`dbTenants(tx)`** takes a transaction of your app, so that a change of members is saved together with yours. At the levels `repeatable read` and `serializable` it throws for the changes that the last owner can't make, because two owners could leave at once there.

**If you wrote a `TenancyStore` of your own**, it works as before. `removeMember`, `setMemberRole`, `freezeMember` and `activateMember` can take one more argument, `was`, which `createMembers` gives them: change the member only while they are still that.
