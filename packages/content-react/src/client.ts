import type { ContentEntry, ContentUpdatePatch, ContentWriteInput, EntryList, EntryQuery } from '@openprim/content'

/** Your routes, as the screens call them. Each route finds out itself who is asking, and calls the function of the same name. */
export interface ContentClient {
  /** `listEntries` */
  list(query?: EntryQuery): Promise<EntryList>
  /** `createEntry` */
  create(input: ContentWriteInput): Promise<ContentEntry>
  /** `updateEntry`. `version` is the `updatedAt` of the entry that was on the screen. */
  update(id: string, patch: ContentUpdatePatch, options: { version: Date }): Promise<ContentEntry>
  publish(id: string): Promise<ContentEntry>
  schedule(id: string, at: Date): Promise<ContentEntry>
  unpublish(id: string): Promise<ContentEntry>
  trash(id: string): Promise<ContentEntry>
  restore(id: string): Promise<ContentEntry>
  remove(id: string): Promise<void>
}
