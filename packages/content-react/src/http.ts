import type { ContentEntry, EntryList } from '@openprim/content'
import { HttpError, httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { ContentClient } from './client.js'

/** The client for `handleContent` of `@openprim/content/http` at this address. Make it once, outside your components. */
export function httpContent(url: string, options?: HttpOptions): ContentClient {
  const { read, write } = httpCalls(url, { ...options, dates: ['publishedAt', 'createdAt', 'updatedAt', 'deletedAt'] })
  const changed = async (call: string, input: object) => {
    const entry = await write<ContentEntry | null>(call, input)
    return entry && typeof entry.id === 'string' ? entry : notOurs()
  }
  return {
    async list(query) {
      const list = await read<EntryList | null>('list', query)
      return list && Array.isArray(list.items) ? list : notOurs()
    },
    create: (input) => changed('create', { input }),
    update: (id, patch, { version }) => changed('update', { id, patch, version }),
    publish: (id) => changed('publish', { id }),
    schedule: (id, at) => changed('schedule', { id, at }),
    unpublish: (id) => changed('unpublish', { id }),
    trash: (id) => changed('trash', { id }),
    restore: (id) => changed('restore', { id }),
    async remove(id) { await write('remove', { id }) },
  }
}

/** Something else answered, in the same shape by chance. */
function notOurs(): never {
  throw new HttpError('The server gave an answer that we can not read.', 'NOT_OURS')
}
