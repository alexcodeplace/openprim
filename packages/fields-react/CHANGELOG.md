# @openprim/fields-react

## 0.2.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/fields@0.6.3
  - @openprim/util@0.8.2

## 0.2.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/fields@0.6.1

## 0.2.1

### Patch Changes

- Updated dependencies [db1d09c]
- Updated dependencies [a6134be]
  - @openprim/fields@0.6.0
  - @openprim/util@0.7.0

## 0.2.0

### Minor Changes

- 6689bde: Fields come with their route and a client for the browser:
  
  - `handleFields(request, { db, origin, actor, mayEdit })` from `@openprim/fields/http` loads and saves the values and blocks of a record, its versions, and options pages. `mayEdit` says who may change a record, and an options page names its own rights. With `definitions`, people can also create and change groups, blocks and options pages.
  - `httpFields('/api/admin/fields')` from `@openprim/fields-react` speaks to it. `getValues` and `getBlocks` give what is stored, its version, and the definitions that an editor needs.
- a0b3783: Fields have one system now. Every field type works on every record, on Postgres and on D1, with the same calls.
  
  - `registerFieldGroups(db, groups)` tells the database about the groups in your code, once when the app starts. After that you only name a group by its key.
  - `setValues` keeps the fields that you leave out. It can check that nobody else saved in the meantime, does a repeated change once, and saves your own queries together with the values (`onChange`).
  - `pushSchema(db)` creates the tables, and `moveOldFields(db, { groups })` copies what earlier versions stored.
  - `setValues` changes a field with `readOnly` only when `actor` has the right `fields.editReadOnly`, or is `system`.
  - What is stored can always be read, however long it is. The limit of 1 MB for one value counts when you save it, and the error names the field.
  - On Postgres, a long text or a file with a lot of `meta` fits. `pushSchema` replaces two indexes for it, and so does the migration of Drizzle Kit.
  - Rich text and files inside a repeater or a group get the same checks as those at the top.
  
  | Before | After |
  |---|---|
  | `fieldsMigrationSql()`, one text | `await pushSchema(db)`, or `fieldsMigrationSql('postgres')` and `fieldsMigrationSql('d1')`, a list of statements |
  | `fieldsRecursiveEavForwardMigrationSql(adapter)`, `fieldsRuntimeMigrationSql(adapter)` | `fieldsMigrationSql(adapter)` |
  | `fieldsRecursiveEavReverseMigrationSql` | gone |
  | `planFieldsRecursiveEavMigration`, `readFlatFieldValues`, `snapshotFlatFieldsCorpus`, `fieldDefinitionRefsForPlan`, `parseLegacyMultipleValueJson`, `FIELDS_RECURSIVE_EAV_MIGRATION_ID` and code of your own that writes the plan | `await moveOldFields(db, { groups })` |
  | `const group = defineFieldGroup({ key, label, location, fields })`, and `codeGroups: [group]` in every call | `await registerFieldGroups(db, [{ key, label, location, fields }])` at the start |
  | `setEntityValues(db, { id, canEditFields: true }, { ref: { entityType: 'product', entityId }, groupId: 'specs', resolved, values: { material: 'Oak' } })`, which removed the fields that were left out | `setValues(db, { userId, capabilities: ['fields.edit'] }, { type: 'product', id }, { specs: { material: 'Oak' } })`, which keeps them. `null` removes a field |
  | `setEntityValues(…, { resolveRef })` | `setValues(…, { mayLink })` |
  | `getEntityValues(db, { entityType, entityId }, { entityType, codeGroups })`: `{ material }` | `(await getValues(db, { type, id })).values`: `{ specs: { material } }` |
  | `deleteEntityValues(db, { entityType, entityId })` | `removeValues(db, actor, { type, id })` |
  | a group for one `subType`: `resolveGroups(db, { entityType, subType, codeGroups })` | `setValues(…, { where: { subType } })` |
  | `listGroups`, `resolveGroups` | `resolveFieldGroups(db)` |
  | `createGroup(db, actor, group)` | `createFieldGroup(db, actor, { definition: group, operationId }, { authorization })` |
  | `updateGroup`, `deleteGroup` | `previewFieldGroupChange`, then `applyFieldGroupChange` |
  | `defineFinalFieldGroup`, `resolveFinalFieldGroups` | `defineFieldGroup`, which also takes the short form, and `resolveFieldGroups` |
  | types `CodeFinalFieldGroup`, `ResolvedFinalFieldGroup` | `CodeFieldGroup`, `ResolvedFieldGroup` |
  | types `LegacyFieldGroup`, `LegacyFieldDefinition`, `LegacyFieldType` | `SimpleFieldGroup`, `SimpleFieldDefinition`, `SimpleFieldDefinition['type']` |
  | types `TextField`, `TextAreaField`, `NumberField`, `BooleanField`, `SelectField`, `DateField`, `ColorField`, `UrlField`, `EmailField`, `MediaField`, `RelationshipField`, `BaseField` | `Extract<SimpleFieldDefinition, { type: 'text' }>` and so on |
  | types `LocationRule`, `FieldOrigin` | `SimpleFieldGroup['location']`, `'code' \| 'db'` |
  | types `MediaRef`, `RelRef`, `ScalarValue` | `MediaFieldRef`, `EntityFieldRef`, `unknown` |
  | type `EntityId` | `string` |
  | `isFieldGroupConflictError(error)`, `isFieldStoreError(error)` | `isFieldValuesChangedError(error)` for a save that came too late |
  | `canonicalFieldsMigrationHash`, `escapeFieldPathSegment`, `fieldPath` from `@openprim/fields/migrate` | from `@openprim/fields` |
  | type `RelRefResolver` | `SetValuesOptions['mayLink']` |
  | type `FieldValueMap` (values of one record), `FieldValue`, `ResolvedFieldGroup` of the older kind | `RuntimeFieldValueMap` for one group, `GroupedValues` for a record |
  | `Actor` is `{ id, canEditFields, canManageGroups }` | `{ userId, capabilities }` with `fields.edit` |
  | `previewFieldsCodeReconciliation`, `applyFieldsCodeReconciliation` | `registerFieldGroups` for groups. Blocks and options pages: `createFieldBlock`, `createOptionsPage` |
  | `FieldGroupConflictError`, `FieldStoreError` and their `is…` functions | gone. A save that came too late throws `FieldValuesChangedError` (409) |
  | a file field gives `{ key, url, mime, meta }` | `{ id, kind: 'file', mimeType }`, where `id` is the key. Ask your storage for the address |
  | a relation gives `{ entityType, entityId }`, a date gives a `Date` | a list of `{ entityType, id }`, and `'2026-12-24'`, which is the day in UTC |
  | a file field with `accept` | the same, and `setValues(…, { media })`, which tells the type and size of a file |
  | groups for two kinds of records with the same key, for example `specs` for `product` and for `brand` | a key belongs to one group: `product_specs` and `brand_specs`. Give `moveOldFields` the groups with the key that they had, and it changes the key. Everywhere else, use the new keys |
  
  No longer exported from `@openprim/fields`:
  
  | Before | After |
  |---|---|
  | `FIELD_TYPES` | the type `FieldType`, or the list `COMPLETE_FIELD_TYPES` of `@openprim/fields-react` |
  | `FIELD_KEY_RE`, `isMultipleCapable`, `FIELD_DEFINITION_LIMITS`, `validateConditionalDependencies` | `parseFieldGroupDefinition` checks a group, and `parseFieldDefinition` one field |
  | `FIELD_VALUE_LIMITS`, `validateValues(group, values)` | `setValues` checks what it saves, and `validateFieldValue` one value |
  | `typedValues`, `InferValues` | `(await getValues(db, ref)).values[key]`, with a type of your own |
  | `assertNoCrossGroupFieldKeyConflict`, `assertNoCodeKeyShadow` | nothing. Values are kept by group, so two groups can have a field with the same key |
  | `assertCanEditFields(actor)` | `assertCan(actor, 'fields.edit')` from `@openprim/util/actor` |
  | `assertCanManageGroups(actor)` | your `authorization`, which the calls that change definitions ask |
  | the classes `FieldDefinitionVersionError`, `FieldDefinitionIntegrityError` | `isFieldDefinitionVersionError(error)`, `isFieldDefinitionIntegrityError(error)` |
  | `FieldsStoreContractError`, `FieldsHeadlessError`, `isFieldsStoreContractError`, `isFieldsHeadlessError`, type `FieldsStoreErrorCode` | `error.name` and `error.code` |
  | `FieldsImportError` | the same name from `@openprim/fields/migrate` |
  | `legacyFieldToFinalDefinition`, `legacyFieldGroupToFinalDefinition` | `defineFieldGroup`, which also takes the short form |
  | `materializeLegacyFieldDefinitionVersion`, `referencedFieldDefinitionVersions`, and the types `FieldsMigrationCorpusCheckpoint`, `MigratedFieldValueNode`, `FieldsRecursiveEavMigrationPlan`, `FieldsAdapterKind`, `FieldsFlatCorpusReader` | `moveOldFields`, with the types `MoveOldFieldsOptions` and `MovedFields` |
  | `sanitizeFieldHtml`, `isSanitizedFieldHtml`, `assertSerializableFieldPresentation` | `formatFieldValue`, which cleans rich text with your `sanitizer` |
  | `serializeFieldValue`, `deserializeFieldValue`, `isCanonicalFieldValuePath` | `encodeFieldValueNodes`, `decodeFieldValueNodes` |
  | `repeaterRows(value)`, `flexibleRows(value, layoutKey)` | `value`, `value.filter((row) => row.layoutKey === layoutKey)` |
  | `evaluateConditionalRule(rule, values)`, `resolveConditionalPath` | `evaluateConditionalLogic([[rule]], values)` |
  | `queryFieldEntities`, `validateFieldsEntityQuery`, `resolveQueryFieldPath`, and the types `FieldPredicate`, `FieldsEntityQuery`, `FieldsAuthorizedQueryScope`, `FieldsEntityQueryAdapter` | `queryEntities(db, { entityType, facets })` and the type `Facet`. It looks at the fields of a group itself, not inside its rows |
  | `validateBlockPublication` | `validateBlockDocument` |
  | `createFieldsAutosave`, `pruneFieldsAutosaves`, and the types `FieldsAutosaveMutation`, `FieldsAutosaveRetentionPolicy` | `captureFieldsRevision` with `FieldsRevisionCommand`, which keeps a version |
  | `predictPublishedFieldsImportCorpus`, `fieldsExportManifestHash` | nothing. `publishFieldsImport` of `@openprim/fields/migrate` checks this itself |
  | types `FieldsDefinitionEffects`, `FieldsCodeReconciliationPlan` | `FieldsDefinitionChangeOptions`, and nothing for the plan |
  | type `ScalarChoice` from `@openprim/fields/schema` | `string \| number` |
  | types `FieldInputProps`, `FieldInputRegistry` from `@openprim/fields-react` | `ReactFieldSurfaceProps`, `ReactFieldSurfaceRegistry` |
  
  In `@openprim/fields-react`:
  
  | Before | After |
  |---|---|
  | `<FieldValuesForm groups onSubmit />` | `<CompleteFieldValuesEditor fields={group.fields} value onChange />`, once per group |
  | `<FieldGroupEditor />`, `useFieldGroupBuilder` | `<FieldGroupDefinitionBuilder value onChange />` |
  | types `EntityRef`, `EntityType`, `FieldValueMap`, `FieldGroup`, `ResolvedFieldGroup`, `FieldDefinition`, `FieldValue` from `@openprim/fields-react` | `EntityRef`, `EntityType`, `RuntimeFieldValueMap`, `FieldGroup`, `ResolvedFieldGroup`, `AnyFieldDefinition` from `@openprim/fields`, and `unknown` for one value |
  | `FieldsProvider`, `useFieldsClient`, `FieldsClient`, `useEntityFields`, `useFieldValues`, `referenceInputs` | gone: load and save the values yourself, and pass them as `value` |
  
  **What you have to do:** stop the older version of your app, run `pushSchema` (or generate a migration with Drizzle Kit), then `moveOldFields` with the groups from your code, until `done` is true. Until then, every call that reads or saves values throws and says so.
  
  `moveOldFields` throws, before it copies anything, when a value belongs to a group or field that it can't find. Add the group, or name what you don't need any more: `moveOldFields(db, { groups, leave: ['old_group.title'] })`.
  
  The tables `field_values` and `field_groups` stay as they are, so nothing is lost if you have to go back. What the older version saves after that is not copied again.
- 35e76e5: Pick one or several entries from a list that is too long to show: `<Combobox label="Authors" multiple load={({ query, cursor }) => api.get('/authors', { query: { query, cursor } })} value={authors} onValueChange={setAuthors} />`. With `options` it searches in a list that you have already.
  
  | Before | After |
  |---|---|
  | `<AsyncOptionSearch source={{ search }} onChoose={add} selectedKeys={keys} label="Users" />` from `@openprim/fields-react` | `<Combobox multiple load={search} value={users} onValueChange={setUsers} label="Users" />` from `@openprim/ui-primitives` |
  | options with `{ key, label, value, description }` | `{ value, label, description }`, where `value` is the text that was `key`. Everything else in an option comes back with it |
  | `search({ query, cursor, limit, signal })`, with `cursor: null` for the first page | `load({ query, cursor, signal })`, without a `cursor` for the first page. How many you send is up to you |
  | `minQueryLength={2}` | give back an empty page: `load={({ query }) => query.length < 2 ? { items: [], nextCursor: null } : …}` in an `async` function |
  | the types `AsyncFieldOption`, `AsyncFieldOptionPage`, `AsyncFieldOptionRequest`, `AsyncFieldOptionSource` and `AsyncOptionSearchProps` | `ComboboxOption`, `ComboboxRequest` and `ComboboxProps` |
  
  `@openprim/fields-react` no longer needs `@openprim/ui-primitives`.
- 617d05d: Going back to a version works for everybody who may change the record, also when it has read-only fields. Without the right `fields.editReadOnly`, `restoreFieldsRevision` keeps today's value of every read-only field instead of throwing `is read-only`. That includes the blocks and rows that are still there. In a block or row that was gone, the field gets its `defaultValue`, or nothing. With the right, everything comes back as it was.
  
  - The answer has `kept`, the names of the read-only fields that differ from the version, for example `['sale.price']`, so your page can say so. `restoreRevision` of `httpFields` gives it too, and so does `restoreEntryVersion` of `@openprim/content/fields` when there are any.
  - `setOptionsValues` keeps the fields that you leave out, so a read-only field can be left out there. In a block, send back the value that you read.
  - `setValues`, `saveBlocks`, `handleFields` and `saveEntry` have the same rule for read-only fields as `setBlockDocument` and `setOptionsValues`.
  - `BlockDocumentEditor` starts a new block with the `defaultValue` of its fields, also of the read-only ones.
  
  A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.
  
  What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.
  
  **What you have to do:** show `kept` where people go back to a version. Your own code passes `system` from `@openprim/util/actor` as the actor to change read-only fields.
- 468f53e: Shorter names, and one word for one thing. What you get from a provider or a database has its name: `resend(key)`, `paypal(options)`, `nodePg(url, schema)`. One secret is an argument of its own, with the options behind it. A store in your database starts with `db`, and stand-ins for tests say what they are.
  
  `resend`, `ses`, `postmark`, `brevo` and `sendgrid` check the message themselves and take `retry`, so `createMail` is only for a provider of your own. `nodePg` takes an address and opens the pool for you, and `db.close()` ends it. `sandbox: true` in `paypal`, `paypalHolds` and `paypalSaved` talks to PayPal's test site.
  
  The functions for email, `anthropic`, `openaiCompat`, `paypal`, `paypalHolds` and `paypalSaved` refuse a key that is missing, empty or not text when you call them, and not only at the first request. `openaiCompat('', { baseUrl })` is for a server of your own that needs no key.
  
  | Before | After |
  |---|---|
  | `makeAnthropicAdapter({ apiKey: key, ...more })` from `@openprim/ai/anthropic` | `anthropic(key, { ...more })` |
  | `makeGoogleAdapter({ apiKey: key, ...more })` from `@openprim/ai/google` | `google(key, { ...more })` |
  | `makeOpenAiCompatAdapter({ apiKey: key, ...more })` from `@openprim/ai/openai-compat` | `openaiCompat(key, { ...more })` |
  | `makeVercelEvaluationAdapter` from `@openprim/ai/vercel-evaluation` | `vercelEvaluation` |
  | `makeSystemOneEvaluationAdapter` from `@openprim/ai/systemone-evaluation` | `systemOneEvaluation` |
  | `makeMockAdapter` from `@openprim/ai/mock` | `createMock` |
  | `makeMockEvaluationAdapter` from `@openprim/ai/mock` | `createMockEvaluation` |
  | `AnthropicCreds` from `@openprim/ai/anthropic` | `AnthropicOptions` |
  | `GoogleCreds` from `@openprim/ai/google` | `GoogleOptions` |
  | `OpenAiCompatCreds` from `@openprim/ai/openai-compat` | `OpenAiCompatOptions` |
  | `new PaypalProvider(options)` from `@openprim/billing/paypal` | `paypal(options)` |
  | `createCache(createKvBackend(kv))` from `@openprim/cache/kv` | `kvCache(kv)` |
  | `createCache(createRedisBackend(redis))` from `@openprim/cache/redis` | `redisCache(redis)` |
  | `createRedisBackend(redis)` and `createRedisRefreshLock(redis)` from `@openprim/cache/redis`, each by itself | `sharedRedis(redis).backend` and `sharedRedis(redis).lock` |
  | `createKvBackend(kv)` from `@openprim/cache/kv`, by itself | gone. `kvCache(kv)` is the whole cache |
  | `createDurableObjectSnapshotStore` from `@openprim/cache/snapshot/durable-object` | `durableObjectSnapshots` |
  | `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` | `createSettlementDispatch` |
  | `createDbSettingsStore` from `@openprim/content/settings` | `dbSettings` |
  | `createContentSearchProvider` from `@openprim/content` | `createContentSearch` |
  | `createNodePgClient({ pool: new pg.Pool({ connectionString: url }), schema, ...more })` from `@openprim/db/postgres/node-pg` | `nodePg(url, schema, { ...more })` from `@openprim/db/node-pg` |
  | `createNodePgClient({ pool: new Pool({ connectionString: url }), schema, ...more })` | `nodePg(url, schema, { ...more })` |
  | `createNodePgClient({ pool, schema, ...more })` | `nodePg(pool, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, schema, ...more })` from `@openprim/db/postgres-js` | `postgresJs(url, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, ...more })` | `postgresJs(url, undefined, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, schema, ...more })` from `@openprim/db/neon-serverless` | `neonServerless(url, schema, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, ...more })` | `neonServerless(url, undefined, { ...more })` |
  | `createPgliteClient({ schema, ...more })` from `@openprim/db/pglite` | `pglite(schema, { ...more })` |
  | `createPgliteClient()` | `pglite()` |
  | `createPgliteClient({ ...more })` | `pglite(undefined, { ...more })` |
  | `createD1Client(binding, { schema, ...more })` from `@openprim/db/sqlite/d1` | `d1(binding, schema, { ...more })` from `@openprim/db/d1` |
  | `createD1Client(binding)` | `d1(binding)` |
  | `createD1Client(binding, { ...more })` | `d1(binding, undefined, { ...more })` |
  | `D1ClientOptions` from `@openprim/db/sqlite/d1` | `D1Options` from `@openprim/db/d1` |
  | `createDbSubmissionStore` from `@openprim/forms/store` | `dbSubmissions` |
  | `new MorningProvider(options)` from `@openprim/invoicing/morning` | `morning(options)` |
  | `new MorningProvider()` | `morning()` |
  | `new MockInvoiceProvider(issue)` from `@openprim/invoicing` | `createMockInvoicing(issue)` |
  | `new MockInvoiceProvider()` | `createMockInvoicing()` |
  | `createMorningClient` from `@openprim/invoicing/morning` | `morningClient` |
  | `createMorningIssuerVerifier` from `@openprim/invoicing/morning` | `morningVerifier` |
  | `createMorningDocumentReader` from `@openprim/invoicing/morning/read` | `morningReader` |
  | `pushInvoiceIssuersSchema` from `@openprim/invoicing/issuers` | `pushSchema` |
  | `pushInvoiceDocumentsSchema` from `@openprim/invoicing/documents` | `pushSchema` |
  | `makeResendAdapter({ apiKey: key, ...more })` from `@openprim/mail/resend` | `resend(key, { ...more })` |
  | `makePostmarkAdapter({ serverToken, ...more })` from `@openprim/mail/postmark` | `postmark(serverToken, { ...more })` |
  | `makeSendGridAdapter({ apiKey: key, ...more })` from `@openprim/mail/sendgrid` | `sendgrid(key, { ...more })` |
  | `makeBrevoAdapter({ apiKey: key, ...more })` from `@openprim/mail/brevo` | `brevo(key, { ...more })` |
  | `makeSesAdapter` from `@openprim/mail/ses` | `ses` |
  | `createMail(makeResendAdapter({ apiKey: key, ...more }))` from `@openprim/mail` | `resend(key, { ...more })` |
  | `createMail(makePostmarkAdapter({ serverToken, ...more }))` | `postmark(serverToken, { ...more })` |
  | `createMail(makeSendGridAdapter({ apiKey: key, ...more }))` | `sendgrid(key, { ...more })` |
  | `createMail(makeBrevoAdapter({ apiKey: key, ...more }))` | `brevo(key, { ...more })` |
  | `createMail(makeSesAdapter(options))` | `ses(options)` |
  | `createMail(makeResendAdapter({ apiKey: key }), { retry })`, and the same with the other providers | `resend(key, { retry })` |
  | `makeCaptureAdapter({ store, ...more })` from `@openprim/mail/capture` | `createMailCapture(store, { ...more })` |
  | `makeFakeMailAdapter` from `@openprim/mail/testing` | `createFakeMail` |
  | `makeResendScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `resendScheduler(key, { ...more })` |
  | `makeBrevoScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `brevoScheduler(key, { ...more })` |
  | `makeSendGridScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `sendgridScheduler(key, { ...more })` |
  | `makeResendBatch({ apiKey: key, ...more })` from `@openprim/mail/batch/resend` | `resendBatch(key, { ...more })` |
  | `makePostmarkBatch({ serverToken, ...more })` from `@openprim/mail/batch/postmark` | `postmarkBatch(serverToken, { ...more })` |
  | `ResendAdapterConfig` from `@openprim/mail/resend` | `ResendOptions` |
  | `PostmarkAdapterConfig` from `@openprim/mail/postmark` | `PostmarkOptions` |
  | `SendGridAdapterConfig` from `@openprim/mail/sendgrid` | `SendGridOptions` |
  | `BrevoAdapterConfig` from `@openprim/mail/brevo` | `BrevoOptions` |
  | `SesAdapterConfig` from `@openprim/mail/ses` | `SesOptions` |
  | `makeBrevoAdapter` from `@openprim/marketing/brevo` | `brevo` |
  | `makeSelfManagedAdapter` from `@openprim/marketing/self-managed` | `createSelfManaged` |
  | `createDbNotificationStore` from `@openprim/notifications/inbox` | `dbInbox` |
  | `createInboxChannel(createDbNotificationStore(options))` from `@openprim/notifications/inbox` | `dbInbox(options)` |
  | `createInboxChannel(store)` from `@openprim/notifications/inbox`, with a store of your own | gone. Write the channel yourself: `{ channel: 'inbox', send: async (message, recipient) => … }`, which saves the message with your `store.put` and gives `{ ok: true, id }` |
  | `createEmailChannel` from `@openprim/notifications/email` | `emailChannel` |
  | `createWebPushChannel` from `@openprim/notifications/webpush` | `webPushChannel` |
  | `createRealtimeClient({ url, ...more })` from `@openprim/realtime/client` | `createRealtime(url, { ...more })` |
  | `makeQueueConsumer` from `@openprim/realtime/server` | `createQueueConsumer` |
  | `RealtimeClientOptions` from `@openprim/realtime/client` | `RealtimeOptions` |
  | `makeQuerierRecordStore` from `@openprim/record-store/querier` | `dbRecords` |
  | `makeD1RecordStore` from `@openprim/record-store/d1` | `d1Records` |
  | `makeInMemoryRecordStore` from `@openprim/record-store` | `createMemoryRecords` |
  | `createTriadRbac` from `@openprim/tenancy/rbac-triad` | `dbRoles` |
  | `createR2Storage({ bucket, ...more })` from `@openprim/uploads/storage-r2` | `r2(bucket, { ...more })` |
  | `createR2MultipartStorage({ bucket, ...more })` from `@openprim/uploads/multipart-r2` | `r2Multipart(bucket, { ...more })` |
  | `createPostgresStorage` from `@openprim/uploads/storage-postgres` | `postgresStorage` |
  | `CreateR2StorageOptions` from `@openprim/uploads/storage-r2` | `R2Options` |
  | every name with `Seller` in it from `@openprim/commerce-marketplace/settlement`, `@openprim/commerce-marketplace/documents`, `@openprim/commerce-marketplace/purchase`, `@openprim/commerce-marketplace-react/settlement`, such as `applySeller` | the same with `Vendor`, such as `applyVendor` |
  | `PaypalProvider`, `MorningProvider` and `MockInvoiceProvider` as classes, for `new`, `extends` or `instanceof` | only types. `paypal(options)`, `morning(options)` and `createMockInvoicing(issue)` make them |
  | `stripe(options)` from `@openprim/billing/stripe` and `morning(options)` from `@openprim/billing/morning`, with options of the type `unknown` | the options need their type: `StripeCreds` or `MorningCreds` |
  | `getProvider`, `setProviderFactories`, and the types `BillingProviderName`, `ProviderFactory` and `ProviderFactories` from `@openprim/billing` | gone. Call `stripe(options)`, `morning(options)` or `paypal(options)` from its own path |
  | `getAdapter`, `registerMarketingAdapter`, and the types `MarketingAdapterName`, `MarketingAdapterFactory` and `MarketingAdapterDeps` from `@openprim/marketing` | gone. Call `brevo(options)` or `createSelfManaged(options)` from its own path, with `complianceStore` in the options |
  | `createSharedCache({ backend: createRedisBackend(redis), lock: createRedisRefreshLock(redis), namespace })` | `createSharedCache({ ...sharedRedis(redis), namespace })` |
  | `defineForm(form)` from `@openprim/forms` gives `{ ok, value }` | it gives the form, or throws a `FormDefinitionError`. `parseForm(form)` gives `{ ok, value }`, for a form out of your database |
  | `client.subscribe(listener)` and `client.retain()` of `@openprim/realtime/client`, for one kind of event | `const stop = live.on('order.paid', listener)`, which connects, too. The others stay |
  
  The import paths:
  
  | Before | After |
  |---|---|
  | `@openprim/db/postgres/node-pg` | `@openprim/db/node-pg` |
  | `@openprim/db/postgres/postgres-js` | `@openprim/db/postgres-js` |
  | `@openprim/db/postgres/neon-serverless` | `@openprim/db/neon-serverless` |
  | `@openprim/db/postgres/pglite` | `@openprim/db/pglite` |
  | `@openprim/db/sqlite/d1` | `@openprim/db/d1` |
  
  And the words in options, props and results. The columns in your database keep their names:
  
  | Before | After |
  |---|---|
  | `quantity` of a line in `@openprim/tax/calculator` and `/line-pricing`, of a `DocumentLineItem` in `@openprim/invoicing`, and of a line in `preparePurchase` and `PurchaseView` | `qty` |
  | `seller` of a `MarketplaceCatalogItem` | `vendor` |
  | `sellers` of `PurchaseSettlementFacts` | `vendors` |
  | `listAudit(db, { actor })` | `listAudit(db, { actorId })` |
  | `listAudit(db, { tenant })` | `listAudit(db, { tenantId })` |
  | `{ account, tenancy }` in `@openprim/entitlements` | `{ account, tenantId }` |
  | `<CartProvider initialCart>` | `<CartProvider initialData>` |
  | `<AuthProvider initialUser>` | `<AuthProvider initialData>` |
  | `onChange` of the editors in `@openprim/fields-react`, and of `<LanguageSwitcher>` | `onValueChange` |
  | `fetchImpl` in the options of `@openprim/mail`, `@openprim/marketing/brevo` and `stripeTax` | `fetch` |
  
  What TypeScript does not show, so search your code for it:
  
  - **`listAudit` with a filter that you build before the call,** such as `const filter = { tenant, limit }`. It throws until you write `tenantId` and `actorId`.
  - **`fetchImpl` in options that you build before the call.** It is not read any more, so the request goes out through the normal `fetch`. Look at your tests first.
  - **The clients of `@openprim/db` with the old options behind the new name.** `pglite({ dataDir })` and `d1(binding, { schema })` compile, but take the object for your tables. Write `pglite(undefined, { dataDir })` and `d1(binding, schema)`.
  - **The `field` of an error.** For a line without a right number of pieces it is `qty`, in `@openprim/tax` and in a marketplace purchase, and `line.qty` in `@openprim/invoicing/documents`.
  - **The `name` of an error.** `SellerSettlementError` is `VendorSettlementError`, and `SellerBindingError` is `VendorBindingError`. Every `code` is the same as before.
  - **A form with a mistake in it.** `defineForm` throws, so a file that has such a form does not load any more.
  - **JavaScript without types.** All words in the table above are ignored under their old name, or refused.

### Patch Changes

- a30a64d: One package to install, one place to import from, and one line of styles.
  
  `npm install @openprim/ui-primitives` brings Radix, the calendar and the list library along. Everything comes from the main path, and your bundler takes only what you use. The text editors live together in `@openprim/ui-editor`, and the Astryx components have a package of their own, `@openprim/ui-astryx`.
  
  | Before | After |
  |---|---|
  | `import { Button } from '@openprim/ui-primitives/radix'` | `import { Button } from '@openprim/ui-primitives'` |
  | `import { Button } from '@openprim/ui-primitives/Button'`, and the same for every other component | `import { Button } from '@openprim/ui-primitives'` |
  | `import { cn, surface } from '@openprim/ui-primitives/cva'` | `import { cn, surface } from '@openprim/ui-primitives'` |
  | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives/direction'` | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives'` |
  | `import { VirtualList } from '@openprim/ui-primitives/virtual'` | `import { VirtualList } from '@openprim/ui-primitives'` |
  | `import { EditorWidget, isEditorWidgetError } from '@openprim/ui-primitives/editor-widget'`, and its types | the same names from `@openprim/ui-editor` |
  | `<EditorWidget onChange={setHtml} ariaLabel="Body" ariaDescribedBy="hint" />` | `<EditorWidget onValueChange={setHtml} aria-label="Body" aria-describedby="hint" />` |
  | `<RichTextEditor onChange={setHtml} aria-label="Body" />` | `<RichTextEditor onValueChange={setHtml} aria-label="Body" />` |
  | `import { Selector } from '@openprim/ui-primitives/astryx'` | `import { Selector } from '@openprim/ui-astryx'`, after `npm install @openprim/ui-astryx` |
  | `import { installAnchorPositioningFallback } from '@openprim/ui-primitives/astryx/positioning'` | `import { installAnchorPositioningFallback } from '@openprim/ui-astryx'` |
  | `anchorPositioningSupport` and its types from `@openprim/ui-primitives/astryx/positioning` | the same names from `@openprim/ui-astryx` |
  | `labelIdOf(id)` from `/Field` | `useFieldControl()?.labelId` |
  | `FieldContext` and the type `FieldControlState` from `/Field` | `Field` gives the values and `useFieldControl()` reads them. The type is `NonNullable<ReturnType<typeof useFieldControl>>` |
  | the types `ToastTone` and `ToastVariantProps` from `/Toast` | `NonNullable<ToastOptions['tone']>` from `@openprim/ui-primitives` |
  | the type `TabsTriggerWithBadgeProps` from `/Tabs` | `ComponentProps<typeof TabsTriggerWithBadge>`, with `ComponentProps` from `react` |
  | `npm install @openprim/ui-primitives react-day-picker @radix-ui/react-select …` | `npm install @openprim/ui-primitives`. Remove the `@radix-ui/*` packages, `react-day-picker` and `@tanstack/react-virtual` unless you import them yourself |
  | `@source '…/@openprim/ui-primitives/dist/**/*.js'`, `@import '@openprim/ui-tokens/base.css'` and `@import '@openprim/ui-tokens/theme.css'` | `@import '@openprim/ui-primitives/styles.css'`, after `@import 'tailwindcss'` |
  
  In Astro, give `client:load` and the like a file of your own, for example `src/components/ColorMode.ts` with `export { ColorModeToggle as default } from '@openprim/ui-primitives'`. Straight from the package, the page loads all components with it, the calendar too.
  
  The text editors now have a border, spacing and buttons in your colors. They need `@import '@openprim/ui-editor/styles.css'` for it, also when you use the form of `@openprim/content-react`.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [6eb9998]
- Updated dependencies [67302c1]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [6689bde]
- Updated dependencies [87e0272]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [3d6782b]
- Updated dependencies [d46a863]
- Updated dependencies [ff71a31]
- Updated dependencies [d922dbc]
- Updated dependencies [6ec604a]
- Updated dependencies [581d293]
- Updated dependencies [a0b3783]
- Updated dependencies [617d05d]
- Updated dependencies [1f89263]
- Updated dependencies [5a733ea]
- Updated dependencies [7a45b5d]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [e11398f]
- Updated dependencies [f9a58df]
- Updated dependencies [d59394c]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/fields@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [8e570ae]
  - @openprim/fields@0.4.0

## 0.1.5

### Patch Changes

- 29ec9a9: Dialogs open in the middle, the layout components have gaps, buttons take your accent, and more fixes in the interface packages. Update them together.
  
  **How it looks**
  
  - `DialogContent` opens in the middle of the screen, with padding, and scrolls when it is too long. Before, it had no position, and its own backdrop caught the clicks. Menus, lists and tooltips open above it.
  - `ui-tokens` has the spacing that `Stack`, `Grid`, `Cluster`, `Container`, `Divider`, `ScrollArea` and `AspectRatio` ask for: `--openprim-space-1` to `--openprim-space-24`. Without it their gaps and padding were zero.
  - `Grid` counts its columns by its own width. It had one column unless another layout component was around it.
  - The focus outline has the width and color of your tokens. The browser's own outline showed before.
  - `themeToCss` mixes the accent shades from your palette. Buttons, tabs and lists were always indigo. The default palette stays as it is.
  
  **How it works**
  
  - `SelectTrigger` and `RadioGroup` take the label, hint, error and `required` of their `Field`.
  - `Calendar` gives `onSelect` the day that was clicked, also for a range or several days. It gave the end of the range or the last day, for example when somebody clicked before the start.
  - `toast()` returns the ID that `dismiss` takes.
  - The notification list says that loading failed and offers another try, and the keyboard stays there. It said that there was nothing. When "Mark read" fails, it says so. The bell follows the list when both get the same `client`.
  - Reviews keep their `purchaseId` when your server sends it. Its type is now optional, because a public list can leave it out.
  - Entries from `useContentList` and after saving have real dates, as their type says, also when your client passes on JSON.
  - Names for screen readers and voice control contain the text that people see: calendar days, "H2" in the editor, "Notifications, 1 unread", "Mark read", "Move up", "Move down", "Remove field", "Parent blocks", "Ancestor blocks" and "Block type".
  
  **What you can remove, or have to look at**
  
  - A position and padding of your own for dialogs. Classes on the child of `<DialogContent asChild>` win over ours. CSS of your own that centers a dialog without `translate` needs `translate: none`.
  - Your own `--openprim-space-*`. They win if they are on `:root` after `base.css`.
  - Your own accent shades. They still win when they come after the CSS of `themeToCss`.
  - Gaps and padding you added because ours were missing. Now you have both.
  - `id` and `aria-*` that you passed to `SelectTrigger` by hand. They win.
  - Tests that look for the old names, for example `Move Summary up`. It is `Move up: Summary` now, and `Mark "Hello" read` is `Mark read: Hello`.
- Updated dependencies [c4d5923]
- Updated dependencies [37b7830]
- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/fields@0.3.0
  - @openprim/ui-primitives@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/fields@0.2.5
  - @openprim/ui-primitives@0.2.3

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/fields@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/fields@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.1

### Patch Changes

- 479fcef: Expose the current immutable Block revision and support published-only group reads. Render each existing Block at its saved revision, limit insertion to compatible bindings, and edit registered attributes through labeled controls.
- Updated dependencies [298659b]
- Updated dependencies [4b4b2a3]
- Updated dependencies [ce3b0fa]
- Updated dependencies [2adbb70]
- Updated dependencies [36ea523]
- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [2f3a805]
- Updated dependencies [aaca991]
- Updated dependencies [387dd0e]
- Updated dependencies [426a8d3]
- Updated dependencies [d8b2cdf]
- Updated dependencies [e04f47c]
- Updated dependencies [d19e8d3]
- Updated dependencies [b7546f9]
- Updated dependencies [51daefd]
- Updated dependencies [e5e1e0e]
- Updated dependencies [ee5c15d]
- Updated dependencies [531f2b1]
- Updated dependencies [d0edcc4]
- Updated dependencies [b099f9d]
- Updated dependencies [7b83c26]
- Updated dependencies [c9b2eaf]
- Updated dependencies [479fcef]
- Updated dependencies [b054b1c]
- Updated dependencies [bfac888]
- Updated dependencies [a3ea69e]
  - @openprim/fields@0.2.0
  - @openprim/ui-primitives@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.2

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.1.0

#### Minor Changes

- 44a0773: Add complete accessible React editing surfaces for all field families, async option sources, recursive definitions and values, Options Pages, Blocks, revision workflows, validation summaries, and adopter-defined custom field surfaces.

#### Patch Changes

- Updated dependencies [f498d41]
- Updated dependencies [c14c95f]
- Updated dependencies [8e51a00]
- Updated dependencies [d89b7e1]
- Updated dependencies [6c1383f]
- Updated dependencies [b781d60]
  - `fields` (0.2.0)

### 0.0.2

#### Patch Changes

- 1fd8651: Make the D1 atomicity capability truthful and stop advertising an interactive transaction the driver does not have.

  `db` — `createD1Client` no longer exposes a `transaction` member or `TransactionIdentity`, and is no longer assignable to `TransactionalDatabase`. Cloudflare D1 has no interactive transaction callback API, so the previous shape was a false claim that failed at runtime with `Failed query: begin`; D1 gets a typed atomic batch seam over exactly one real `binding.batch(...)` call instead. Genuinely transactional adapters (Postgres) keep the callback-minted transaction, exact identity semantics and rollback.

  The transaction handle splits in two: `Transaction<S>` is now the dialect-neutral mutation handle (`execute()` only), while the Postgres query-builder surface (`select`/`insert`/`update`/`delete`) lives on `PostgresTransaction<S>`. Callers that use query builders inside a transaction must type against `PostgresTransaction<S>`.

  `withTransactionIdentity` becomes public API. It was marked internal, yet every package's real-Postgres harness needs it to produce a value satisfying `TransactionalDatabase`, and three packages had resorted to importing it through a relative path into `db/src` — which breaks the moment these packages are consumed as published `dist`. Consumers that build their own driver client now have a supported way to brand it.

  Every downstream consumer is migrated: transaction parameters re-annotated, PG test harnesses branded through the public helper or rebuilt on the first-party adapters, and `PgliteTransactionalDatabase` now declares the `$client` the driver actually attaches.

  Two latent defects surfaced and are fixed, both the same shape — code reading one result shape through a cast that hid the mismatch from the compiler:

  - `content` — `taxonomy.ts` read `result.rows` behind an `as { rows?: unknown[] }` cast, so `isInSubtree` always returned false and the depth-cap query never matched. `moveTerm` would accept a parent inside its own subtree (creating a cycle) and allow a subtree past the depth cap, raising no error.
  - `affiliate` — `maturity-sweep.ts` cast every `execute()` result to `{ rows }`. Its opening probe short-circuits the sweep when empty, so on a handle returning the other shape the sweep silently promoted nothing and moved no money.

  Both now normalize both shapes rather than casting to one: `execute()` yields a plain row array inside a platform-wrapped transaction and the driver's `{ rows }` envelope on an unwrapped handle, and consuming code must tolerate either.

  Breaking at the seam, released as minor: these packages are pre-1.0.0 and stay 0.x until the deliberate public release.
- Updated dependencies [1fd8651]
- Updated dependencies [ee63372]
- Updated dependencies [d515db0]
  - `fields` (0.1.0)

### 0.0.1

#### Patch Changes

- `fields` (0.0.1)
