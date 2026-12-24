import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { SubmissionClient, SubmitFn } from './seams.js'

/**
 * The client for `handleForms` of `@openprim/forms/http` at this address: `submit` for `FormRenderer`, and the whole client for
 * `SubmissionsTable`. Make it once, outside your components.
 */
export function httpForms(url: string, options?: HttpOptions): SubmissionClient & { submit: SubmitFn } {
  const { read, write } = httpCalls(url, options)
  return {
    list: (formId, query) => read('list', { ...query, formId }),
    async delete(formId, id) { await write('delete', { formId, id }) },
    submit: (formId, data, renderToken) => write('submit', { formId, data, renderToken }),
  }
}
