import { useCall, useList, useListWithCall } from '@openprim/util/react'
import type { SubmissionClient, SubmissionPage } from './seams.js'

export interface UseSubmissionsOptions {
  /** How many come at once. Your server decides when you leave it out. */
  limit?: number
  includeSpam?: boolean
  /** The first page, when your server has loaded it already. */
  initialData?: SubmissionPage
}

/** The messages of a form, page by page. `error` is what your client threw, with the `code` and `status` of an `HttpError`. */
export function useSubmissions(client: SubmissionClient, formId: string, { limit, includeSpam, initialData }: UseSubmissionsOptions = {}) {
  const list = useList(({ cursor }) => client.list(formId, { limit, includeSpam, cursor }), [formId, limit, includeSpam], { client, initialData })
  const { setItems } = list
  const removal = useCall(async (id: string) => {
    await client.delete(formId, id)
    setItems((items) => items.filter((item) => item.id !== id))
  }, [client, formId])
  return Object.assign(useListWithCall(list, removal), { remove: removal.run })
}
