import { expect, it } from 'vitest'
import * as content from './index.js'

it('has what the README and the guides use', () => {
  for (const name of [
    'pushSchema', 'contentMigrationSql', 'registerContentTypes', 'moveOldContent', 'contentSchema', 'contentEntries',
    'createEntry', 'updateEntry', 'publish', 'schedule', 'unpublish', 'trash', 'restore', 'setStatus', 'remove', 'publishDue', 'getEntry', 'listEntries',
    'setEntryPassword', 'openEntry', 'listRevisions', 'getRevision', 'restoreRevision', 'createContentAutosave', 'getContentAutosave',
    'createContentSearchProvider', 'contentSearchSql', 'pushSearch', 'slugFrom', 'ContentLifecycleError', 'ContentQueryError', 'ContentAuthorizationError',
    'defineContentType', 'defineContentStatus', 'defaultContentStatuses', 'resolveContentTypes', 'resolveContentStatuses', 'createContentType', 'createContentStatus',
    'compileContentRoutes', 'resolveContentRoute', 'resolveContentTemplate', 'generateContentSchema',
    'exportContent', 'parseContentImport', 'planContentImport', 'startContentImport', 'resumeContentImport', 'publishContentImport', 'rollbackContentImport',
  ]) expect(content, name).toHaveProperty(name)
})
