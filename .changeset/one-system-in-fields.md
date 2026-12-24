---
"@openprim/fields": minor
"@openprim/fields-react": minor
---

Fields have one system now. Every field type works on every record, on Postgres and on D1, with the same calls.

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
