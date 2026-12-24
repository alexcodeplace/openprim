import { assertCan, type Actor } from '@openprim/util/actor'
import {
  createReusableBlockResolver, DEFAULT_BLOCK_POLICY, resolveFieldBlocks, setBlockDocument, validateBlockDocument,
  type BlockDocument, type BlockPolicy, type CodeFieldBlock, type CurrentBlockDocument,
} from './blocks.js'
import { FieldsLifecycleError } from './definition-lifecycle.js'
import type { RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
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
 */
export async function saveBlocks(
  db: FieldsDb, actor: Actor, input: { ref: RecordRef; document: BlockDocument; version: string; parentRevisionId: string; operationId?: string },
  { codeBlocks, blockPolicy = DEFAULT_BLOCK_POLICY, ...settings }: SaveBlocksOptions = {},
): Promise<CurrentBlockDocument> {
  assertCan(actor, 'fields.edit')
  const { ref, version, parentRevisionId, operationId = crypto.randomUUID() } = input, options = recordOptions(settings)
  const registry = await resolveFieldBlocks(db, { codeBlocks })
  const document = await validateBlockDocument(input.document, registry, createReusableBlockResolver(db), { ...options, actor }, blockPolicy)
  return setBlockDocument(db, actor, { ref, document, registry, expectedVersion: version, operationId, parentRevisionId }, options)
}
