/** Membership and consent, program links and visitor-bound attribution. Money moves through the existing account/earn/payout capabilities. */
export { enrollAffiliate, getAffiliateEnrollment, setAffiliateEnrollmentStatus } from './programs/membership.js'
export { createProgramLink, setProgramLinkActive, listProgramLinks } from './programs/links.js'
export { recordProgramClick, resolveProgramAttribution } from './programs/clicks.js'
export { pushProgramsSchema } from './programs/migrate.js'
export { programTerms, programClick, programsSchema, programsDbSchema } from './programs/schema.js'
export type { ProgramsDbSchema } from './programs/schema.js'
export { ProgramError, isProgramError } from './programs/errors.js'
export type { ProgramErrorCode } from './programs/errors.js'
export type { ProgramActor, EnrollmentStatus, ProgramKind, ProgramEnrollment, ProgramLink,
  ProgramLinkCursor, ProgramLinkPage, ProgramAttribution, ProgramClickResult,
  EnrollAffiliateInput, SetAffiliateEnrollmentStatusInput, CreateProgramLinkInput,
  SetProgramLinkActiveInput, ListProgramLinksInput, RecordProgramClickInput,
  ResolveProgramAttributionInput } from './programs/types.js'
