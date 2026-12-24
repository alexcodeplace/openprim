/**
 * cms blueprint · wiring seam for `@openprim/content` + `@openprim/db`.
 *
 * Host-owned glue: create the tables, tell the database about the content types, and give people their rights. The principal that
 * `@openprim/auth` gives for a signed-in user is a content `Actor` as it is.
 */
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { contentSchema, defineContentType, pushSchema, registerContentTypes, type Actor, type ContentSchema } from '@openprim/content'

export type ContentDb = TransactionalDatabase<ContentSchema>

export const post = defineContentType({ key: 'post', name: 'Post', plural: 'Posts', public: true })
const { create, read, readPrivate, editOwn, editOthers, editPrivate, editPublished, publish, deleteOwn, deleteOthers, deletePublished } = post.capabilities

/** The rights of each role, for `createAuth`. */
export const ROLES = {
  author: [create, read, editOwn, deleteOwn],
  editor: [create, read, readPrivate, editOwn, editOthers, editPrivate, editPublished, publish, deleteOwn, deleteOthers, deletePublished],
}

export type SeededContent = {
  db: ContentDb
  client: PGlite
  editorActor: Actor
  /** Writes, but may not publish. */
  authorActor: Actor
}

export async function createContentDb(): Promise<SeededContent> {
  const client = new PGlite()
  const db = drizzle(client, { schema: contentSchema }) as unknown as ContentDb
  await pushSchema(db)
  await registerContentTypes(db, [post])
  return {
    db,
    client,
    editorActor: { userId: 'editor-1', capabilities: ROLES.editor },
    authorActor: { userId: 'author-2', capabilities: ROLES.author },
  }
}
