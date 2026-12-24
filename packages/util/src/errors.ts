export type PublicError = {
  code: string
  status: number
  /** The inputs that were wrong, if the error names them. */
  fields: { field: string; code: string }[]
}

/**
 * What to tell a visitor about an error, or null when it's none of their business. It never has our message or the cause.
 *
 * Errors that a visitor may know about say so themselves. Yours can do it too:
 * `get publicError() { return { code: 'SOLD_OUT', status: 409 } }`.
 */
export function publicError(error: unknown): PublicError | null {
  if (typeof error !== 'object' || error === null) return null
  const { publicError: known, field } = error as { publicError?: { code?: unknown; status?: unknown } | null; field?: unknown }
  const { code, status } = known ?? {}
  if (typeof code !== 'string' || typeof status !== 'number') return null
  // 500 means that something broke inside.
  if (!Number.isInteger(status) || status < 400 || status > 599 || status === 500) return null
  return { code, status, fields: typeof field === 'string' && field !== '' ? [{ field, code }] : [] }
}

/**
 * What your visitors read, by the code of the error. `ORDER_VALIDATION.email` is the text for one field, and `INTERNAL` is for
 * everything without a text of its own.
 */
export type ErrorTexts = Readonly<Record<string, string>> & { readonly INTERNAL: string }

/** The one shape of every error that reaches the browser. */
export type ErrorAnswer = {
  error: { code: string; message: string; fields: { field: string; code: string; message: string }[] }
}

export type ErrorResponseOptions = {
  /** The headers that you gave to `auth.require`. They can hold the cookies of a renewed sign-in, which have to reach the browser with an error too. */
  answer?: Headers
  /** Gets every error from 500 up, because those are yours to fix. `console.error` unless you say otherwise. */
  report?: (error: unknown) => void
}

/**
 * The answer for an error, for every route: `app.onError((error) => errorResponse(error, texts))`. Everything that isn't meant for
 * visitors is a 500 without details.
 */
export function errorResponse(error: unknown, texts: ErrorTexts, { answer: given, report = console.error }: ErrorResponseOptions = {}): Response {
  const { code, status, fields } = publicError(error) ?? { code: 'INTERNAL', status: 500, fields: [] }
  if (status >= 500) report(error)
  const text = (name: string) => (Object.hasOwn(texts, name) ? texts[name] : undefined)
  const message = text(code) ?? texts.INTERNAL
  const answer: ErrorAnswer = {
    error: { code, message, fields: fields.map((each) => ({ ...each, message: text(`${each.code}.${each.field}`) ?? message })) },
  }
  const response = Response.json(answer, { status })
  given?.forEach((value, name) => {
    // Two cookies are two headers. What describes a body describes the page that isn't sent now.
    if (name === 'set-cookie') response.headers.append(name, value)
    // A page may be kept for everybody, and an error may not.
    else if (/(?:^|-)cache-control$|^surrogate-control$/.test(name) && !/\b(?:private|no-store)\b/i.test(value)) response.headers.set('cache-control', 'no-store')
    else if (!name.startsWith('content-') && name !== 'etag') response.headers.set(name, value)
  })
  return response
}
