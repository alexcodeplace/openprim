import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { Comment, CommentInput, CommentStatus, ListQuery, Page } from './types.js'

export type { Comment, CommentAuthor, CommentGuest, CommentInput, CommentStatus, CommentTarget, ListQuery, Page } from './types.js'

export interface CommentClient {
  /** The published comments of a record. Moderators can ask for every status, and leave out `target`. */
  list(query?: ListQuery): Promise<Page<Comment>>
  post(input: CommentInput): Promise<Comment>
  edit(id: string, body: string): Promise<Comment>
  setStatus(id: string, status: CommentStatus): Promise<Comment>
  remove(id: string): Promise<void>
}

/** The client for `handleComments` of `@openprim/comments/http` at this address. */
export function httpComments(url: string, options?: HttpOptions): CommentClient {
  const { read, write } = httpCalls(url, options)
  return {
    list: (query) => read('list', query),
    post: (input) => write('post', input),
    edit: (id, body) => write('edit', { id, body }),
    setStatus: (id, status) => write('setStatus', { id, status }),
    async remove(id) { await write('remove', { id }) },
  }
}
