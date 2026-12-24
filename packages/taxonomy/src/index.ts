export type { Actor } from '@openprim/util/actor'

export { TermConflictError, TermCycleError, TermHasChildrenError, TermNotFoundError, TermValidationError } from './errors.js'
export { MAX_TERM_DEPTH, type TermRef } from './model.js'
export type { SqlReader, TaxonomyDb } from './db.js'

export { pushSchema } from './push-schema.js'
export { taxonomyAssignments, taxonomyD1Sql, taxonomyMigrationSql, taxonomySchema, taxonomyTerms, type TaxonomySchema } from './schema.js'

export {
  countTerms, createTerm, deleteTerm, listTerms, mergeTerm, updateTerm,
  type CountTermsInput, type DeleteTermOptions, type TermChange, type TermChangeOptions,
} from './terms.js'
export { setTerms, termsOf, type SetTermsInput } from './records.js'
