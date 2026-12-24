import { assertCan, can, type Actor } from '@openprim/util/actor'
import { flag, handleCalls, maybe, number, object, orNull, read, refusal, shape, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import {
  createReusableBlockResolver, DEFAULT_BLOCK_POLICY, deleteBlockDocument, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, resolveFieldBlocks, setBlockDocument, validateBlockDocument,
  type BlockDocument, type BlockPolicy, type CodeFieldBlock, type FieldBlockChangeStrategy, type FieldBlockDefinition, type FieldBlockDefinitionPatch,
} from './blocks.js'
import {
  applyFieldBlockChange, applyFieldGroupChange, applyOptionsPageDeactivation, createFieldBlock, createFieldGroup, createOptionsPage, previewFieldBlockChange, previewFieldGroupChange,
  previewOptionsPageDeactivation, updateOptionsPage, type FieldsDefinitionChangeOptions,
} from './definition-calls.js'
import { groupDefinitionRef, resolveFieldGroups, type FieldGroupChangeStrategy, type FieldGroupPatch, type ResolvedFieldGroup } from './definition-lifecycle.js'
import { resolveFieldDefinitionVersion } from './definitions.js'
import { createLocationResolverRegistry, type LocationContext } from './location.js'
import type { EntityRef, RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
import {
  getOptionsValues, resolveOptionsPages, setOptionsValues,
  type CodeOptionsPage, type OptionsPageDeactivateStrategy, type OptionsPageDefinition, type OptionsPagePatch, type ResolvedOptionsPage,
} from './options.js'
import type { FieldsRecordOptions } from './record-change.js'
import { getValues, setValues, type GroupedValues, type SetValuesOptions, type StoredValues } from './record-values.js'
import { captureFieldsRevision, diffFieldsRevisions, listFieldsRevisions, restoreFieldsRevision, type FieldsRevision, type FieldsRevisionCursor } from './revisions.js'
import type { FieldGroup } from './schema.js'

type Where = NonNullable<SetValuesOptions['where']>

export type HandleFieldsOptions = CallOptions & Omit<SetValuesOptions, 'version' | 'operationId' | 'where'> & {
  db: FieldsDb
  /** Whether this person may change this record. It is asked before anything of it is read, too. */
  mayEdit(record: RecordRef, actor: Actor): boolean | Promise<boolean>
  /** What else is true for the record, when not all of its groups are for the whole type. For example `{ subType: 'post' }`. */
  where?(record: RecordRef): Where | Promise<Where>
  /** The id of your own version of the record, when it has versions. Its blocks and field versions are saved for this one. */
  parentRevision?(record: RecordRef): string | Promise<string>
  /** The blocks and options pages that your code defines. */
  codeBlocks?: readonly CodeFieldBlock[]
  codePages?: readonly CodeOptionsPage[]
  /** How large a document of blocks can be. */
  blockPolicy?: BlockPolicy
  /** For people who define groups, blocks and options pages in the browser, as in `createFieldGroup`. Without it nobody can. */
  definitions?: Omit<FieldsDefinitionChangeOptions, 'codeBlocks' | 'codePages'>
}

/** The values of a record, and the groups that it has fields from. */
export type EditableValues = StoredValues & { groups: ResolvedFieldGroup[] }

/** The blocks of a record, with every definition that the editor needs. Those that are only for older blocks can not be inserted. */
export interface EditableBlocks {
  document: BlockDocument
  version: string
  blocks: { block: FieldBlockDefinition; revision: number; insertable?: false }[]
  groups: { group: FieldGroup; revision: number; insertable?: false }[]
}

/** An options page with its groups, their values and the `version` for `setOptionsValues`. */
export interface EditableOptionsPage extends StoredValues {
  page: ResolvedOptionsPage
  groups: ResolvedFieldGroup[]
}

const TEXTS = {
  FIELDS_RECORD_NOT_FOUND: 'This is not there any more, or you may not change it.',
  FIELD_VALIDATION: 'Please check this value.',
  FIELD_VALUES_CHANGED: 'Somebody else changed these values. Please load them again.',
  FIELDS_INVALID: 'Please check what you entered.',
  FIELDS_FORBIDDEN: 'You may not do this.',
  FIELDS_NOT_FOUND: 'This is not there any more.',
  FIELDS_CHANGED: 'Something changed in the meantime. Please look at it again.',
}

const record = shape({ type: text, id: text })
/** `setValues` checks the values themselves. */
const grouped: Reads<GroupedValues> = (value, field) => {
  const groups = object(value, field)
  for (const [key, values] of Object.entries(groups)) object(values, `${field}.${key}`)
  return groups as GroupedValues
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const revisionId: Reads<string> = (value, field) => {
  if (typeof value !== 'string' || !UUID.test(value)) throw refusal('INVALID_INPUT', 422, field)
  return value
}
/** The time and the id of the last one on the page. */
const revisionCursor: Reads<FieldsRevisionCursor> = (value, field) => {
  const [at = '', id] = text(value, field).split(' '), createdAt = new Date(at)
  if (Number.isNaN(createdAt.getTime())) throw refusal('INVALID_INPUT', 422, field)
  return { createdAt, id: revisionId(id, field) }
}

/** As `setValues` sees it: a rule about something that `where` does not tell counts for nothing. */
function isTold(parameter: string, context: LocationContext): boolean {
  if (parameter === 'actorRole') return context.actorRoles !== undefined
  if (parameter.startsWith('taxonomy')) return context.taxonomy !== undefined
  return (context as unknown as Record<string, unknown>)[parameter] !== undefined
}

/**
 * The server side of the field editors, at one address. `httpFields` of `@openprim/fields-react` speaks to it. Values need the right
 * `fields.edit`, and definitions what your `definitions.authorization` asks for.
 */
export async function handleFields(request: Request, options: HandleFieldsOptions): Promise<Response> {
  const { db, definitions, onChange, sanitize, mayLink, media, fieldTypes, cloneResolver, codeBlocks, codePages } = options
  if (typeof options.mayEdit !== 'function') throw new TypeError('mayEdit is missing')
  const assertMayEdit = async (ref: RecordRef, actor: Actor) => {
    assertCan(actor, 'fields.edit')
    // An options page has calls of its own, with the rights that it names.
    if (ref.type === 'options' || !await options.mayEdit(ref, actor)) throw refusal('FIELDS_RECORD_NOT_FOUND', 404)
  }
  const defining = (): FieldsDefinitionChangeOptions => {
    if (!definitions) throw refusal('NOT_OFFERED', 404)
    return { ...definitions, codeBlocks, codePages }
  }
  /** The definitions that this person may change. */
  const theirs = async <T extends { key: string }>(all: Iterable<T>, actor: Actor, refOf: (key: string) => EntityRef): Promise<T[]> => {
    const { authorization } = defining(), found: T[] = []
    for (const definition of all) {
      try {
        await authorization.assert(actor, 'manageDefinitions', refOf(definition.key))
      } catch {
        continue
      }
      found.push(definition)
    }
    return found
  }
  /** `mayEdit` was asked before, and an options page names its own rights. What is left to ask is where a relation points to. */
  const calling: FieldsRecordOptions = {
    ...(sanitize ? { sanitizer: { sanitizeHtml: sanitize } } : {}),
    mediaMetadata: media, fieldTypeRegistry: fieldTypes, cloneResolver, onChange,
    authorization: {
      async assert(_actor, action, { entityType, entityId }) {
        const links = action === 'readTarget' || action === 'writeReverseTarget'
        if (links && mayLink && !await mayLink({ type: entityType, id: entityId })) throw refusal('FIELDS_FORBIDDEN', 403)
      },
      assertDefinitionMigration() { throw refusal('FIELDS_FORBIDDEN', 403) },
    },
  }
  const change = async (ref: RecordRef, version: string) =>
    ({ ref, expectedVersion: version, operationId: crypto.randomUUID(), parentRevisionId: await options.parentRevision?.(ref) ?? crypto.randomUUID() })

  return handleCalls(request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    getValues: read({ record }, async ({ record: ref }, actor): Promise<EditableValues> => {
      await assertMayEdit(ref, actor)
      const context: LocationContext = { ...await options.where?.(ref), entityType: ref.type, entityId: ref.id }
      const locations = createLocationResolverRegistry(), groups: ResolvedFieldGroup[] = []
      for (const group of await resolveFieldGroups(db)) {
        const rules = group.location.filter((all) => all.every(({ parameter }) => isTold(parameter, context)))
        if (group.active && await locations.evaluate(rules, context)) groups.push(group)
      }
      return { ...await getValues(db, ref, { cloneResolver }), groups }
    }),
    setValues: write({ record, values: grouped, version: maybe(text) }, async ({ record: ref, values, version }, actor) => {
      await assertMayEdit(ref, actor)
      return setValues(db, actor, ref, values, { version, where: await options.where?.(ref), onChange, sanitize, mayLink, media, fieldTypes, cloneResolver })
    }),
    getBlocks: read({ record }, async ({ record: ref }, actor): Promise<EditableBlocks> => {
      await assertMayEdit(ref, actor)
      const [registry, current, allGroups] = [await resolveFieldBlocks(db, { codeBlocks }), await getBlockDocument(db, actor, { ref }, calling), await resolveFieldGroups(db)]
      const blocks: EditableBlocks['blocks'] = [...registry.blocks.values()].filter(({ active }) => active).map((block) => ({ block, revision: registry.currentRevisions.get(block.key)! }))
      const inBlocks = new Set(blocks.flatMap(({ block }) => block.fieldGroupKeys))
      const groups: EditableBlocks['groups'] = allGroups.filter(({ active, key }) => active && inBlocks.has(key)).map((group) => ({ group, revision: group.revision }))
      // What is saved can be older than the definitions of today, and is shown as it was.
      for (const [name, revision] of Object.entries(current?.definitionVersions ?? {})) {
        const [kind, key = ''] = name.split(':')
        if (kind === 'block' && !blocks.some((known) => known.block.key === key && known.revision === revision)) {
          const old = await registry.definitions.resolve(key, revision)
          if (old) blocks.push({ block: old.definition, revision, insertable: false })
        } else if (kind === 'group' && !groups.some((known) => known.group.key === key && known.revision === revision)) {
          groups.push({ group: (await resolveFieldDefinitionVersion(db, key, revision)).definition, revision, insertable: false })
        }
      }
      return { document: current?.document ?? { version: 1, roots: [] }, version: current?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION, blocks, groups }
    }),
    setBlocks: write({ record, document: object, version: text }, async ({ record: ref, document, version }, actor) => {
      await assertMayEdit(ref, actor)
      const registry = await resolveFieldBlocks(db, { codeBlocks })
      const checked = await validateBlockDocument(document as unknown as BlockDocument, registry, createReusableBlockResolver(db), { ...calling, actor }, options.blockPolicy ?? DEFAULT_BLOCK_POLICY)
      const saved = await setBlockDocument(db, actor, { ...await change(ref, version), document: checked, registry }, calling)
      return { document: saved.document, version: saved.version }
    }),
    removeBlocks: write({ record, version: text }, async ({ record: ref, version }, actor) => {
      await assertMayEdit(ref, actor)
      await deleteBlockDocument(db, actor, await change(ref, version), calling)
    }),

    listRevisions: read({ record, limit: maybe(number), cursor: maybe(orNull(revisionCursor)) }, async ({ record: ref, limit = 20, cursor }, actor): Promise<{ items: readonly FieldsRevision[]; nextCursor: string | null }> => {
      await assertMayEdit(ref, actor)
      const { items, nextCursor } = await listFieldsRevisions(db, actor, { ref, limit, cursor: cursor ?? undefined, kind: 'revision' }, calling)
      return { items, nextCursor: nextCursor && `${nextCursor.createdAt.toISOString()} ${nextCursor.id}` }
    }),
    diffRevisions: read({ record, leftRevisionId: revisionId, rightRevisionId: revisionId }, async ({ record: ref, ...ids }, actor) => {
      await assertMayEdit(ref, actor)
      return diffFieldsRevisions(db, actor, { ref, ...ids }, calling)
    }),
    saveRevision: write({ record, version: text }, async ({ record: ref, version }, actor) => {
      await assertMayEdit(ref, actor)
      return captureFieldsRevision(db, actor, await change(ref, version), calling)
    }),
    restoreRevision: write({ record, revisionId, version: text }, async ({ record: ref, revisionId, version }, actor) => {
      await assertMayEdit(ref, actor)
      return restoreFieldsRevision(db, actor, { ...await change(ref, version), revisionId }, calling)
    }),

    listOptionsPages: read({}, async (_input, actor) => (await resolveOptionsPages(db, { codePages }))
      .filter(({ active, readCapability, manageCapability }) => active && (can(actor, readCapability) || can(actor, manageCapability)))),
    getOptionsPage: read({ key: text }, async ({ key }, actor): Promise<EditableOptionsPage> => {
      const { values, version, definitionVersions } = await getOptionsValues(db, actor, { key }, { ...calling, codePages })
      const page = (await resolveOptionsPages(db, { codePages })).find((each) => each.key === key)
      if (!page) throw refusal('FIELDS_NOT_FOUND', 404)
      return { page, values, version, groups: (await resolveFieldGroups(db)).filter((group) => Object.hasOwn(definitionVersions, group.key)) }
    }),
    setOptionsValues: write({ key: text, values: grouped, version: text }, async ({ key, values, version }, actor) => {
      const saved = await setOptionsValues(db, actor, { key, values, expectedVersion: version, operationId: crypto.randomUUID() }, { ...calling, codePages })
      return { version: saved.version }
    }),

    listGroups: read({}, async (_input, actor) => theirs(await resolveFieldGroups(db, { codeGroups: defining().codeGroups }), actor, groupDefinitionRef)),
    createGroup: write({ definition: object }, ({ definition }, actor) =>
      createFieldGroup(db, actor, { definition: definition as unknown as FieldGroup, operationId: crypto.randomUUID() }, defining())),
    previewGroupChange: write({ key: text, expectedVersion: number, patch: object, strategy: object }, ({ patch, strategy, ...input }, actor) =>
      previewFieldGroupChange(db, actor, { ...input, patch: patch as FieldGroupPatch, strategy: strategy as unknown as FieldGroupChangeStrategy }, defining())),
    applyGroupChange: write({ key: text, impactToken: text, strategy: object }, ({ strategy, ...input }, actor) =>
      applyFieldGroupChange(db, actor, { ...input, strategy: strategy as unknown as FieldGroupChangeStrategy, operationId: crypto.randomUUID() }, defining())),

    listBlocks: read({}, async (_input, actor) =>
      theirs((await resolveFieldBlocks(db, { codeBlocks })).blocks.values(), actor, (key) => ({ entityType: 'fields-block-definition', entityId: key }))),
    createBlock: write({ definition: object }, ({ definition }, actor) =>
      createFieldBlock(db, actor, { definition: definition as unknown as FieldBlockDefinition, operationId: crypto.randomUUID() }, defining())),
    previewBlockChange: write({ key: text, expectedVersion: number, patch: maybe(object), deactivate: maybe(flag), delete: maybe(flag), strategy: object }, ({ patch, strategy, ...input }, actor) =>
      previewFieldBlockChange(db, actor, { ...input, ...(patch ? { patch: patch as FieldBlockDefinitionPatch } : {}), strategy: strategy as unknown as FieldBlockChangeStrategy }, defining())),
    applyBlockChange: write({ key: text, impactToken: text, strategy: object }, ({ strategy, ...input }, actor) =>
      applyFieldBlockChange(db, actor, { ...input, strategy: strategy as unknown as FieldBlockChangeStrategy, operationId: crypto.randomUUID() }, defining())),

    createOptionsPage: write({ definition: object }, ({ definition }, actor) =>
      createOptionsPage(db, actor, { definition: definition as unknown as OptionsPageDefinition, operationId: crypto.randomUUID() }, defining())),
    updateOptionsPage: write({ key: text, expectedVersion: number, patch: object }, ({ patch, ...input }, actor) =>
      updateOptionsPage(db, actor, { ...input, patch: patch as OptionsPagePatch, operationId: crypto.randomUUID() }, defining())),
    previewOptionsPageDeactivation: write({ key: text, expectedVersion: number }, (input, actor) => previewOptionsPageDeactivation(db, actor, input, defining())),
    applyOptionsPageDeactivation: write({ key: text, impactToken: text, strategy: object }, ({ strategy, ...input }, actor) =>
      applyOptionsPageDeactivation(db, actor, { ...input, strategy: strategy as unknown as OptionsPageDeactivateStrategy, operationId: crypto.randomUUID() }, defining())),
  }, { maxBytes: 4 * 1024 * 1024 })
}
