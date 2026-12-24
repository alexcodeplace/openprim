import type { FieldError, StoredSubmission } from '@openprim/forms'

export type { FieldError, StoredSubmission }

export type SubmitResult = { ok: true; id: string } | { ok: false; errors: FieldError[] }

/** Sends a form to your server, which checks it. `data` has everything in the form: the fields, what `formToken` gave, and the answer of a captcha. */
export type SubmitFn = (formId: string, data: Record<string, unknown>) => Promise<SubmitResult>

export interface SubmissionPage {
  items: StoredSubmission[]
  /** Null after the last page. */
  nextCursor: string | null
}

/** Your routes for the admin page. They call `listSubmissions` and `deleteSubmission` with whoever is signed in. */
export interface SubmissionClient {
  list(formId: string, opts?: { limit?: number; cursor?: string; includeSpam?: boolean }): Promise<SubmissionPage>
  delete(formId: string, id: string): Promise<void>
}
