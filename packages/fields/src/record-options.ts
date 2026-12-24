import { assertCan, can, type Actor } from '@openprim/util/actor'
import {
  createReusableBlockResolver, DEFAULT_BLOCK_POLICY, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, resolveFieldBlocks, setBlockDocument, validateBlockDocument,
  type BlockDocument, type BlockPolicy, type CodeFieldBlock, type CurrentBlockDocument, type InlineBlockNode,
} from './blocks.js'
import { FieldsLifecycleError, fieldsRequestHash } from './definition-lifecycle.js'
import type { RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
import { asOfToday, emptyRequired, groupsOf, inlineBlocks, withoutEmpty } from './read-only.js'
import type { FieldsRecordOptions } from './record-change.js'
import type { SetValuesOptions } from './record-values.js'

export type RecordSettings = Pick<SetValuesOptions, 'sanitize' | 'mayLink' | 'media' | 'fieldTypes' | 'cloneResolver' | 'onChange'>

/**
 * The options of the calls for blocks and versions, when you have checked yourself that this person may change the record, as before
 * `setValues`. They take the same settings.
 */
export function recordOptions({ sanitize, mayLink, media, fieldTypes, cloneResolver, onChange }: RecordSettings = {}): FieldsRecordOptions {
  return {
    ...(sanitize ? { sanitizer: { sanitizeHtml: sanitize } } : {}),
    mediaMetadata: media, fieldTypeRegistry: fieldTypes, cloneResolver, onChange,
    authorization: {
      async assert(_actor, action, { entityType: type, entityId: id }) {
        const links = action === 'readTarget' || action === 'writeReverseTarget'
        if (links && mayLink && !await mayLink({ type, id })) throw new FieldsLifecycleError('access-denied', 'may not point to this record')
      },
      assertDefinitionMigration() { throw new FieldsLifecycleError('access-denied', 'definitions need an authorization of your own') },
    },
  }
}

export interface SaveBlocksOptions extends RecordSettings {
  /** The blocks that your code defines. */
  codeBlocks?: readonly CodeFieldBlock[]
  /** How large a document can be. */
  blockPolicy?: BlockPolicy
}

/**
 * Checks the blocks of a record and saves them. Needs the right `fields.edit`, and you check whether this person may change this record.
 * `version` is what `getBlockDocument` gave, or `EMPTY_BLOCK_DOCUMENT_VERSION`, and `parentRevisionId` your own version of the record.
 *
 * A required field needs something in it, as in `setValues`. That counts for blocks that are new or changed, so a stored one that nobody
 * touched can stay as it is. A read-only field changes only with the right `fields.editReadOnly`. When it was empty already,
 * somebody without that right is not asked for it.
 */
export async function saveBlocks(
  db: FieldsDb, actor: Actor, input: { ref: RecordRef; document: BlockDocument; version: string; parentRevisionId: string; operationId?: string },
  { codeBlocks, blockPolicy = DEFAULT_BLOCK_POLICY, ...settings }: SaveBlocksOptions = {},
): Promise<CurrentBlockDocument> {
  assertCan(actor, 'fields.edit')
  const { ref, version, parentRevisionId, operationId = crypto.randomUUID() } = input, options = recordOptions(settings)
  const registry = await resolveFieldBlocks(db, { codeBlocks })
  const document = await validateBlockDocument(input.document, registry, createReusableBlockResolver(db), { ...options, actor }, blockPolicy)
  const stored = await getBlockDocument(db, actor, { ref }, options)
  // With another version, `setBlockDocument` says that somebody else saved, or that this was saved already.
  if ((stored?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION) === version) await assertFilled(db, actor, document, stored?.document, options)
  return setBlockDocument(db, actor, { ref, document, registry, expectedVersion: version, operationId, parentRevisionId }, options)
}

async function assertFilled(db: FieldsDb, actor: Actor, next: BlockDocument, stored: BlockDocument | undefined, { cloneResolver }: FieldsRecordOptions): Promise<void> {
  const own = ({ children: _children, ...block }: InlineBlockNode) => fieldsRequestHash(JSON.parse(JSON.stringify(block)))
  const before = new Map(inlineBlocks(stored?.roots ?? []).map(({ block }) => [block.id, block]))
  const blocks = inlineBlocks(next.roots), { today, fieldsOf } = await groupsOf(db, blocks), mayFillAll = can(actor, 'fields.editReadOnly')
  for (const { block, at } of blocks) {
    const same = before.get(block.id)
    if (same && await own(same) === await own(block)) continue
    for (const { groupKey, definitionRevision, values } of block.fieldGroups) {
      const fields = asOfToday(await fieldsOf(groupKey, definitionRevision), today(groupKey), false)
      const was = same?.type === block.type ? same.fieldGroups.find((group) => group.groupKey === groupKey) : undefined
      const had = was ? withoutEmpty(await fieldsOf(groupKey, was.definitionRevision), was.values, cloneResolver) : null
      const empty = emptyRequired(fields, had, withoutEmpty(fields, values, cloneResolver), mayFillAll, cloneResolver)
      if (empty !== undefined) throw new FieldsLifecycleError('validation', `the field ${empty} of the block ${block.type} is required`, `${at}.fieldGroups.${groupKey}.${empty}`)
    }
  }
}
