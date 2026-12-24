import type { TermRef } from '@openprim/taxonomy'

/** What entries are called in the tables of `@openprim/taxonomy`. */
export const ENTITY_TYPE = 'content'

export type ContentStatus = string

export type ContentVisibility = 'public' | 'private' | 'members'

export interface ContentMediaRef {
  id: string
  kind?: string
}

export type ContentTemplateKey = string
export type ContentCommentStatus = 'open' | 'closed'
export type ContentPingStatus = 'open' | 'closed'

/**
 * Final entry columns introduced by the lossless content-model migration.
 * Canonical public entry shape for the registry-aware lifecycle.
 */
export interface ContentEntryCompletion {
  parentId: string | null
  menuOrder: number
  templateKey: ContentTemplateKey | null
  excerpt: string
  featuredMedia: ContentMediaRef | null
  commentStatus: ContentCommentStatus
  pingStatus: ContentPingStatus
  passwordProtected: boolean
  sticky: boolean
  format: string | null
  deletedAt: Date | null
  lastEditedBy: string
  typeDefinitionRevision: number
  statusDefinitionRevision: number
}

export type ContentEntry = {
  id: string
  slug: string
  type: string
  title: string
  body: string
  status: ContentStatus
  visibility: ContentVisibility
  publishedAt: Date | null
  author: string
  terms: TermRef[]
  createdAt: Date
  updatedAt: Date
} & ContentEntryCompletion

export interface ContentTemplateDescriptor {
  key: ContentTemplateKey
  label: string
  typeKeys: readonly string[]
  active?: boolean
  version?: string
}

export interface ContentTemplateRegistry {
  readonly version: string
  resolve(typeKey: string, key: ContentTemplateKey): ContentTemplateDescriptor | undefined
  list(typeKey: string): readonly ContentTemplateDescriptor[]
}

export interface ContentWriteInput {
  slug: string
  type: string
  title: string
  body: string
  excerpt?: string
  visibility?: ContentVisibility
  author?: string
  termIds?: string[]
  parentId?: string | null
  menuOrder?: number
  templateKey?: ContentTemplateKey | null
  featuredMedia?: ContentMediaRef | null
  commentStatus?: ContentCommentStatus
  pingStatus?: ContentPingStatus
  sticky?: boolean
  format?: string | null
}
export type ContentUpdatePatch = Partial<Omit<ContentWriteInput, 'type'>>

export interface ContentPasswordAdapter {
  hash(password: string): Promise<{ credential: string; version: string }>
  verify(password: string, credential: string): Promise<boolean>
  needsRehash?(credential: string): Promise<boolean> | boolean
  issueProof(entryId: string, credentialVersion: string): Promise<string>
  verifyProof(entryId: string, credentialVersion: string, proof: string): Promise<boolean>
}

export type ProtectedContentRead =
  | { access: 'granted'; entry: ContentEntry }
  | { access: 'passwordRequired'; entry: Omit<ContentEntry, 'body'> }

export type ContentSchemaSnapshot = Readonly<Record<string, unknown>>

export interface ContentRevision {
  id: string
  entryId: string
  seq: number
  title: string
  body: string
  slug: string
  type: string
  termIds: string[]
  snapshot?: ContentSchemaSnapshot
  /** The entry has a password, and this person may not read its text. So it is empty here. */
  textHidden?: true
  editor: string
  createdAt: Date
}

/** Cleans HTML, so that nobody can put a script into a text. You choose the library. */
export type Sanitize = (raw: string) => string

/** Postgres and D1 both keep years with four digits. Someone who types a date easily makes one with five. */
export const isYearKept = (date: Date): boolean => /^(?!0000)\d{4}-/.test(date.toISOString())

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
