---
"@openprim/fields": minor
"@openprim/fields-react": minor
---

Fields have one system now. Every field type works on every record, on Postgres and on D1, with the same calls.

- `registerFieldGroups(db, groups)` tells the database about the groups in your code, once when the app starts. After that you only name a group by its key.
- `setValues` keeps the fields that you leave out. It can check that nobody else saved in the meantime, does a repeated change once, and saves your own queries together with the values (`onChange`).
- `pushSchema(db)` creates the tables, and `moveOldFields(db, { groups })` copies what earlier versions stored.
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
| type `FieldValueMap` (values of one record), `FieldValue`, `ResolvedFieldGroup` of the older kind | `RuntimeFieldValueMap` for one group, `GroupedValues` for a record |
| `Actor` is `{ id, canEditFields, canManageGroups }` | `{ userId, capabilities }` with `fields.edit` |
| `previewFieldsCodeReconciliation`, `applyFieldsCodeReconciliation` | `registerFieldGroups` for groups. Blocks and options pages: `createFieldBlock`, `createOptionsPage` |
| `FieldGroupConflictError`, `FieldStoreError` and their `is…` functions | gone. A save that came too late throws `FieldValuesChangedError` (409) |
| a file field gives `{ key, url, mime, meta }` | `{ id, kind: 'file', mimeType }`, where `id` is the key. Ask your storage for the address |
| a relation gives `{ entityType, entityId }`, a date gives a `Date` | a list of `{ entityType, id }`, and `'2026-12-24'` |

No longer exported, because no app used them: `FIELD_TYPES`, `FIELD_KEY_RE`, `isMultipleCapable`, `validateValues`, `typedValues`, `InferValues`, `assertNoCrossGroupFieldKeyConflict`, `assertNoCodeKeyShadow`, `assertCanEditFields`, `assertCanManageGroups`, `FieldDefinitionVersionError`, `FieldsStoreContractError`, `isFieldsStoreContractError`, `legacyFieldToFinalDefinition`, `legacyFieldGroupToFinalDefinition`, `materializeLegacyFieldDefinitionVersion`, `referencedFieldDefinitionVersions`, `FieldDefinitionIntegrityError`, `isSanitizedFieldHtml`, `sanitizeFieldHtml`, `assertSerializableFieldPresentation`, `FIELD_DEFINITION_LIMITS`, `FIELD_VALUE_LIMITS`, `serializeFieldValue`, `deserializeFieldValue`, `isCanonicalFieldValuePath`, `repeaterRows`, `flexibleRows`, `resolveConditionalPath`, `evaluateConditionalRule`, `validateConditionalDependencies`, `queryFieldEntities`, `validateFieldsEntityQuery`, `resolveQueryFieldPath`, `validateBlockPublication`, `createFieldsAutosave`, `pruneFieldsAutosaves`, `FieldsImportError` (use `isFieldsImportError`), `predictPublishedFieldsImportCorpus`, `fieldsExportManifestHash`, `FieldsHeadlessError`, `isFieldsHeadlessError`, and the types `FieldsDefinitionEvent`, `FieldsDefinitionEffects`, `FieldsCodeReconciliationPlan`, `FieldsAutosaveRetentionPolicy`, `FieldPredicate`, `FieldsEntityQuery`, `FieldsAuthorizedQueryScope`, `FieldsEntityQueryAdapter`.

In `@openprim/fields-react`:

| Before | After |
|---|---|
| `<FieldValuesForm groups onSubmit />` | `<CompleteFieldValuesEditor fields={group.fields} value onChange />`, once per group |
| `<FieldGroupEditor />`, `useFieldGroupBuilder` | `<FieldGroupDefinitionBuilder value onChange />` |
| `FieldsProvider`, `useFieldsClient`, `FieldsClient`, `useEntityFields`, `useFieldValues`, `referenceInputs` | gone: load and save the values yourself, and pass them as `value` |

**What you have to do:** run `pushSchema` (or generate a migration with Drizzle Kit), then `moveOldFields` once with the groups from your code. The tables `field_values` and `field_groups` stay as they are, so nothing is lost if you have to go back.
