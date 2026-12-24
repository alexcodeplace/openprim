import { isHttpError, type HttpError } from '@openprim/util/calls/browser'
import { useCall } from '@openprim/util/react'
import { useRef, useState } from 'react'
import type { SubmitFn } from './seams.js'

/** What was wrong, with the name of the field and a text for the person. */
export type FieldErrors = HttpError['fields']

/**
 * Sends a form, and says how it stands. `fieldErrors` has what the server said about single fields, whether it answered with `errors` or
 * refused with an `HttpError`. `error` is the error itself, with its `code` and `status`.
 */
export function useFormSubmit(submit: SubmitFn) {
  const [wrong, setWrong] = useState<FieldErrors>([])
  const last = useRef(0)
  const { run, pending, error } = useCall(async (...form: Parameters<SubmitFn>) => {
    const turn = ++last.current
    setWrong([])
    const result = await submit(...form)
    // A late answer to what was sent before says nothing about the form of now.
    if (!result.ok && turn === last.current) setWrong(result.errors)
    return result
  })
  return { submit: run, pending, error, fieldErrors: isHttpError(error) ? error.fields : wrong }
}
