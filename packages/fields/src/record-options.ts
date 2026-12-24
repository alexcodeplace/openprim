import { assertCan, type Actor } from '@openprim/util/actor'
import {
  createReusableBlockResolver, DEFAULT_BLOCK_POLICY, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, resolveFieldBlocks, setBlockDocument, validateBlockDocument,
  type BlockDocument, type BlockNode, type BlockPolicy, type CodeFieldBlock, type CurrentBlockDocument, type InlineBlockNode,
} from './blocks.js'
import { FieldsLifecycleError, fieldsRequestHash } from './definition-lifecycle.js'
import { resolveFieldDefinitionVersion } from './definitions.js'
import type { RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
import type { FieldsRecordOptions } from './record-change.js'
import { emptyRequired, withoutEmpty, type SetValuesOptions } from './record-values.js'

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
 * touched can stay as it is.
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
  if ((stored?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION) === version) await assertFilled(db, document, stored?.document, options)
  return setBlockDocument(db, actor, { ref, document, registry, expectedVersion: version, operationId, parentRevisionId }, options)
}

async function assertFilled(db: FieldsDb, next: BlockDocument, stored: BlockDocument | undefined, { cloneResolver }: FieldsRecordOptions): Promise<void> {
  const own = ({ children: _children, ...block }: InlineBlockNode) => fieldsRequestHash(JSON.parse(JSON.stringify(block)))
  const before = new Map(inlineBlocks(stored?.roots ?? []).map(({ block }) => [block.id, block]))
  for (const { block, at } of inlineBlocks(next.roots)) {
    const same = before.get(block.id)
    if (same && await own(same) === await own(block)) continue
    for (const { groupKey, definitionRevision, values } of block.fieldGroups) {
      const { definition } = await resolveFieldDefinitionVersion(db, groupKey, definitionRevision)
      const empty = emptyRequired(definition.fields, withoutEmpty(definition.fields, values, cloneResolver))
      if (empty !== undefined) throw new FieldsLifecycleError('validation', `the field ${empty} of the block ${block.type} is required`, `${at}.fieldGroups.${groupKey}.${empty}`)
    }
  }
}

const inlineBlocks = (nodes: readonly BlockNode[], path = 'roots'): { block: InlineBlockNode; at: string }[] => nodes.flatMap((node, index) =>
  node.kind === 'inline' ? [{ block: node, at: `${path}.${index}` }, ...inlineBlocks(node.children ?? [], `${path}.${index}.children`)] : [])
