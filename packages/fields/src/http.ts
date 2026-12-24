import { assertCan, type Actor } from '@openprim/util/actor'
import { handleCalls, maybe, number, object, read, refusal, shape, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import { applyFieldGroupChange, createFieldGroup, previewFieldGroupChange, type FieldsDefinitionChangeOptions } from './definition-calls.js'
import { groupDefinitionRef, resolveFieldGroups, type FieldGroupChangeStrategy, type FieldGroupPatch, type ResolvedFieldGroup } from './definition-lifecycle.js'
import { createLocationResolverRegistry, type LocationContext } from './location.js'
import type { FieldsDb } from './one-write.js'
import type { RecordRef } from './model.js'
import { getValues, setValues, type GroupedValues, type SetValuesOptions, type StoredValues } from './record-values.js'
import type { FieldGroup } from './schema.js'

type Where = NonNullable<SetValuesOptions['where']>

export type HandleFieldsOptions = CallOptions & Omit<SetValuesOptions, 'version' | 'operationId' | 'where'> & {
  db: FieldsDb
  /** Whether this person may change this record. It is asked before its values are read, too. */
  mayEdit(record: RecordRef, actor: Actor): boolean | Promise<boolean>
  /** What else is true for the record, when not all of its groups are for the whole type. For example `{ subType: 'post' }`. */
  where?(record: RecordRef): Where | Promise<Where>
  /** For people who define groups in the browser, as in `createFieldGroup`. Without it nobody can. */
  definitions?: FieldsDefinitionChangeOptions
}

/** The values of a record, and the groups that it has fields from. */
export type EditableValues = StoredValues & { groups: ResolvedFieldGroup[] }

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
  const { db, definitions, onChange, sanitize, mayLink, media, fieldTypes, cloneResolver } = options
  if (typeof options.mayEdit !== 'function') throw new TypeError('mayEdit is missing')
  const assertMayEdit = async (ref: RecordRef, actor: Actor) => {
    assertCan(actor, 'fields.edit')
    if (!await options.mayEdit(ref, actor)) throw refusal('FIELDS_RECORD_NOT_FOUND', 404)
  }
  const defining = () => {
    if (!definitions) throw refusal('NOT_OFFERED', 404)
    return definitions
  }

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
    listGroups: read({}, async (_input, actor) => {
      const { authorization, codeGroups } = defining(), groups: ResolvedFieldGroup[] = []
      for (const group of await resolveFieldGroups(db, { codeGroups })) {
        try {
          await authorization.assert(actor, 'manageDefinitions', groupDefinitionRef(group.key))
        } catch {
          continue // not one that they may change
        }
        groups.push(group)
      }
      return groups
    }),
    createGroup: write({ definition: object }, ({ definition }, actor) =>
      createFieldGroup(db, actor, { definition: definition as unknown as FieldGroup, operationId: crypto.randomUUID() }, defining())),
    previewGroupChange: write({ key: text, expectedVersion: number, patch: object, strategy: object }, ({ patch, strategy, ...input }, actor) =>
      previewFieldGroupChange(db, actor, { ...input, patch: patch as FieldGroupPatch, strategy: strategy as unknown as FieldGroupChangeStrategy }, defining())),
    applyGroupChange: write({ key: text, impactToken: text, strategy: object }, ({ strategy, ...input }, actor) =>
      applyFieldGroupChange(db, actor, { ...input, strategy: strategy as unknown as FieldGroupChangeStrategy, operationId: crypto.randomUUID() }, defining())),
  })
}
