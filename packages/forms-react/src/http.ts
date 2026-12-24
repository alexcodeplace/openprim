import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { SubmissionClient, SubmitResult } from './seams.js'

/**
 * The client for `handleForms` of `@openprim/forms/http` at this address: `submit` for `FormRenderer`, and the whole client for
 * `SubmissionsTable`. Make it once, outside your components.
 */
export function httpForms(url: string, options?: HttpOptions): SubmissionClient & {
  /** A `_key` of `formToken` in `data` saves a message once, also when it is sent twice. `challengeToken` is the answer of a captcha. */
  submit(formId: string, data: Record<string, unknown>, renderToken?: string, challengeToken?: string): Promise<SubmitResult>
} {
  const { read, write } = httpCalls(url, options)
  return {
    list: (formId, query) => read('list', { ...query, formId }),
    async delete(formId, id) { await write('delete', { formId, id }) },
    submit: (formId, data, renderToken, challengeToken) => write('submit', { formId, data, renderToken, challengeToken }),
  }
}
