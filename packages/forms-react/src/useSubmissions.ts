import { useCall, useList } from '@openprim/util/react'
import { useState } from 'react'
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
  const [notRemoved, setNotRemoved] = useState<Error | null>(null)
  const { setItems, error, ...list } = useList(({ cursor }) => {
    setNotRemoved(null)
    return client.list(formId, { limit, includeSpam, cursor })
  }, [formId, limit, includeSpam], { initialData })
  const { run: remove } = useCall(async (id: string) => {
    setNotRemoved(null)
    try {
      await client.delete(formId, id)
    } catch (reason: unknown) {
      const failure = reason instanceof Error ? reason : new Error(String(reason))
      setNotRemoved(failure)
      throw failure
    }
    setItems((items) => items.filter((item) => item.id !== id))
  })
  return { ...list, error: error ?? notRemoved, remove }
}
