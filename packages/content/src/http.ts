import { date, flag, handleCalls, listOf, maybe, number, object, oneOf, orNull, read, refusal, shape, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import { createEntry, listEntries, publish, remove, restore, schedule, trash, unpublish, updateEntry, type ChangeOptions, type EntryContentOptions } from './entries.js'
import { UUID_RE, type ContentUpdatePatch, type ContentWriteInput } from './model.js'
import type { ContentDb } from './query.js'

export type HandleContentOptions = CallOptions & EntryContentOptions & ChangeOptions & { db: ContentDb }

const TEXTS = {
  CONTENT_INVALID: 'Please check what you entered.',
  'CONTENT_INVALID.title': 'Please enter a title.',
  'CONTENT_INVALID.slug': 'Please enter an address without spaces, slashes or quotes.',
  'CONTENT_INVALID.body': 'This text can not be saved. It is probably too long.',
  CONTENT_TEXT_HIDDEN: 'This entry has a password. You may not see its text, so you can not replace it either.',
  'CONTENT_INVALID.at': 'Please choose a time in the future.',
  CONTENT_ADDRESS_TAKEN: 'Something else has this address already. Please choose another one.',
  CONTENT_NOT_FOUND: 'This is not there any more, or you may not do this.',
  CONTENT_FORBIDDEN: 'You may not do this.',
  CONTENT_CHANGED: 'Somebody else changed this in the meantime. Please load it again.',
  CONTENT_QUERY_INVALID: 'We could not read this search. Please try again.',
}

/** Entries can be long. */
const MAX_BYTES = 8 * 1024 * 1024

const id: Reads<string> = (value, field) => {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw refusal('INVALID_INPUT', 422, field)
  return value
}
const future: Reads<Date> = (value, field) => {
  const at = date(value, field)
  if (at.getTime() <= Date.now()) throw refusal('CONTENT_INVALID', 422, field)
  return at
}
const texts = maybe(listOf(text))

/**
 * The server side of the content screens, at one address. `httpContent` of `@openprim/content-react` speaks to it. Every call asks for the
 * same rights as the function of its name.
 */
export async function handleContent(request: Request, options: HandleContentOptions): Promise<Response> {
  const { db, onChange, sanitize, templates, mayAssign, mayUseMedia } = options
  const change = { onChange }, saving = { onChange, sanitize, templates, mayAssign, mayUseMedia }

  return handleCalls(request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    list: read({
      types: texts, statuses: texts, authors: texts, slugs: texts, includeIds: texts, excludeIds: texts, parentId: maybe(orNull(text)), search: maybe(text),
      taxonomy: maybe(listOf(shape({ taxonomy: text, termIds: listOf(text), operator: maybe(oneOf('and', 'or')) }))),
      date: maybe(shape({ after: maybe(date), before: maybe(date), field: maybe(oneOf('createdAt', 'updatedAt', 'publishedAt')) })),
      visibility: maybe(listOf(oneOf('public', 'private', 'members'))),
      orderBy: maybe(oneOf('title', 'author', 'createdAt', 'updatedAt', 'publishedAt', 'menuOrder')), direction: maybe(oneOf('asc', 'desc')),
      limit: maybe(number), cursor: maybe(orNull(text)), page: maybe(number), withTotal: maybe(flag), withStatusCounts: maybe(flag),
    }, (query, actor) => listEntries(db, actor, query)),
    // Both check every value of an entry themselves, and refuse one that they do not know.
    create: write({ input: object }, ({ input }, actor) => createEntry(db, actor, input as unknown as ContentWriteInput, saving)),
    update: write({ id, patch: object, version: date }, ({ id, patch, version }, actor) => updateEntry(db, actor, id, patch as ContentUpdatePatch, { ...saving, version })),
    publish: write({ id }, ({ id }, actor) => publish(db, actor, id, change)),
    schedule: write({ id, at: future }, ({ id, at }, actor) => schedule(db, actor, id, at, change)),
    unpublish: write({ id }, ({ id }, actor) => unpublish(db, actor, id, change)),
    trash: write({ id }, ({ id }, actor) => trash(db, actor, id, change)),
    restore: write({ id }, ({ id }, actor) => restore(db, actor, id, change)),
    remove: write({ id }, ({ id }, actor) => remove(db, actor, id, change)),
  }, { maxBytes: MAX_BYTES })
}
