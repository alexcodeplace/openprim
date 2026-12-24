import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { ContentClient } from './client.js'

/** The client for `handleContent` of `@openprim/content/http` at this address. Make it once, outside your components. */
export function httpContent(url: string, options?: HttpOptions): ContentClient {
  const { read, write } = httpCalls(url, { ...options, dates: ['publishedAt', 'createdAt', 'updatedAt', 'deletedAt'] })
  return {
    list: (query) => read('list', query),
    create: (input) => write('create', { input }),
    update: (id, patch, { version }) => write('update', { id, patch, version }),
    publish: (id) => write('publish', { id }),
    schedule: (id, at) => write('schedule', { id, at }),
    unpublish: (id) => write('unpublish', { id }),
    trash: (id) => write('trash', { id }),
    restore: (id) => write('restore', { id }),
    async remove(id) { await write('remove', { id }) },
  }
}
