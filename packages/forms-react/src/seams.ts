import type { FieldError, StoredSubmission } from '@openprim/forms'

export type { FieldError, StoredSubmission }

export type SubmitResult = { ok: true; id: string } | { ok: false; errors: FieldError[] }

/** PUBLIC submit — the host's intake route. The SERVER runs validate + anti-spam; the browser only POSTs. */
export type SubmitFn = (formId: string, data: Record<string, unknown>, renderToken?: string) => Promise<SubmitResult>

/** Your routes for the admin page. They call `listSubmissions` and `deleteSubmission` with whoever is signed in. */
export interface SubmissionClient {
  list(formId: string, opts?: { limit?: number; cursor?: string; includeSpam?: boolean }): Promise<{
    items: StoredSubmission[]
    nextCursor: string | null
  }>
  delete(formId: string, id: string): Promise<void>
}
