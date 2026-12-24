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
  const call = useCall(async (...form: Parameters<SubmitFn>) => {
    const turn = ++last.current
    setWrong([])
    // A late answer to what was sent before says nothing about the form of now.
    const say = (errors: FieldErrors) => { if (turn === last.current) setWrong(errors) }
    try {
      const result = await submit(...form)
      if (!result.ok) say(result.errors)
      return result
    } catch (reason: unknown) {
      if (isHttpError(reason)) say(reason.fields)
      throw reason
    }
  })
  return { submit: call.run, pending: call.pending, fieldErrors: wrong, get error() { return call.error } }
}
