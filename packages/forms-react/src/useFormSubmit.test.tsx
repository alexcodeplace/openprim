import { HttpError } from '@openprim/util/calls/browser'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { SubmitFn } from './seams.js'
import { useFormSubmit } from './useFormSubmit.js'

const wrong = [{ field: 'email', code: 'required' as const, message: 'Required' }]
const start = (submit: SubmitFn) => renderHook(() => useFormSubmit(submit)).result

it('gives the answer, and what the server said about the fields', async () => {
  const submit = vi.fn<SubmitFn>().mockResolvedValueOnce({ ok: false, errors: wrong }).mockResolvedValue({ ok: true, id: 's1' })
  const result = start(submit)
  await act(async () => { expect(await result.current.submit('f1', {})).toEqual({ ok: false, errors: wrong }) })
  expect(result.current).toMatchObject({ pending: false, error: null, fieldErrors: wrong })
  await act(async () => { expect(await result.current.submit('f1', { email: 'a' })).toEqual({ ok: true, id: 's1' }) })
  expect(result.current.fieldErrors).toEqual([])
  expect(submit).toHaveBeenLastCalledWith('f1', { email: 'a' })
})

it('keeps the error as it came, with its code, status and fields', async () => {
  const refused = new HttpError('Please check the form.', 'INVALID', 422, wrong)
  const result = start(async () => { throw refused })
  await act(async () => { await expect(result.current.submit('f1', {})).rejects.toBe(refused) })
  expect(result.current).toMatchObject({ pending: false, fieldErrors: wrong })
  expect(result.current.error).toBe(refused)
})

it('leaves out a late answer to what was sent before', async () => {
  const answers: ((result: Awaited<ReturnType<SubmitFn>>) => void)[] = []
  const result = start(() => new Promise((resolve) => { answers.push(resolve) }))
  act(() => { void result.current.submit('f1', {}) })
  act(() => { void result.current.submit('f1', { email: 'a' }) })
  await act(async () => answers[1]!({ ok: true, id: 's1' }))
  await act(async () => answers[0]!({ ok: false, errors: wrong }))
  expect(result.current).toMatchObject({ pending: false, fieldErrors: [] })
})
