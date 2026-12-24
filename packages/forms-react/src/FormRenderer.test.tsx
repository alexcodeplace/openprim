import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { HttpError } from '@openprim/util/calls/browser'
import { FormRenderer } from './FormRenderer.js'
import type { FormDef } from '@openprim/forms'
import type { SubmitFn } from './seams.js'

const form: FormDef = {
  id: 'contact',
  antispam: { honeypot: 'nickname' },
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'msg', type: 'textarea', label: 'Message' },
    { name: 'topic', type: 'select', label: 'Topic', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { name: 'tags', type: 'multiselect', label: 'Tags', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
    { name: 'pick', type: 'radio', label: 'Pick', options: [{ value: 'p', label: 'P' }, { value: 'q', label: 'Q' }] },
    { name: 'agree', type: 'checkbox', label: 'Agree' },
    { name: 'age', type: 'number', label: 'Age' },
  ],
}

describe('FormRenderer', () => {
  it('renders a labelled control for each field type', () => {
    render(<FormRenderer form={form} submit={vi.fn<SubmitFn>(async () => ({ ok: true, id: '1' }))} />)
    expect(screen.getByLabelText(/email/i)).toBeTruthy()
    expect(screen.getByLabelText(/message/i)).toBeTruthy()
    expect(screen.getByLabelText(/topic/i)).toBeTruthy()
    // group controls get a bound accessible NAME (not a dangling label)
    expect(screen.getByRole('group', { name: /tags/i })).toBeTruthy()
    expect(screen.getByRole('radiogroup', { name: /pick/i })).toBeTruthy()
  })

  it('renders the honeypot hidden + aria-hidden, and what formToken gave', () => {
    const { container } = render(<FormRenderer form={form} token={{ _renderToken: 'tok-123', _key: 'key-1' }} submit={vi.fn<SubmitFn>(async () => ({ ok: true, id: '1' }))} />)
    const honeypot = container.querySelector('[name="nickname"]') as HTMLElement
    expect(honeypot).toBeTruthy()
    expect(honeypot.getAttribute('aria-hidden')).toBe('true')
    expect(honeypot.getAttribute('tabindex')).toBe('-1')
    for (const value of ['tok-123', 'key-1', 'contact']) expect(container.querySelector(`input[type="hidden"][value="${value}"]`)).toBeTruthy()
  })

  it('sends what somebody chose', async () => {
    const submit = vi.fn<SubmitFn>(async () => ({ ok: true, id: '1' }))
    render(<FormRenderer form={form} submit={submit} token={{ _key: 'key-1' }}><input name="captcha-answer" defaultValue="a human" /></FormRenderer>)
    fireEvent.change(screen.getByLabelText('Age'), { target: { value: '42' } })
    for (const choice of ['Y', 'Q', 'Agree']) fireEvent.click(screen.getByLabelText(choice))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit).toHaveBeenCalledWith('contact', {
      email: '', msg: '', topic: '', tags: ['y'], pick: 'q', agree: true, age: 42, nickname: '', _key: 'key-1', 'captcha-answer': 'a human',
    })
  })

  it('calls onSuccess with the id on a successful submit', async () => {
    const onSuccess = vi.fn()
    const submit = vi.fn<SubmitFn>(async () => ({ ok: true, id: 's9' }))
    render(<FormRenderer form={form} submit={submit} onSuccess={onSuccess} />)
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('s9'))
  })

  it('maps server field errors to the input via aria-describedby', async () => {
    const submit = vi.fn<SubmitFn>(async () => ({ ok: false, errors: [{ field: 'email', code: 'required', message: 'Email required' }] }))
    render(<FormRenderer form={form} submit={submit} />)
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    await waitFor(() => expect(screen.getByText('Email required')).toBeTruthy())
    const email = screen.getByLabelText(/email/i)
    expect(email.getAttribute('aria-describedby')).toBeTruthy()
  })

  it('renders a focusable error-summary region on validation failure', async () => {
    const submit = vi.fn<SubmitFn>(async () => ({ ok: false, errors: [{ field: 'email', code: 'required', message: 'Email required' }] }))
    render(<FormRenderer form={form} submit={submit} />)
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    // a focusable (tabIndex=-1) summary region is rendered among the alert regions
    await waitFor(() => {
      const focusable = screen.getAllByRole('alert').filter((el) => el.getAttribute('tabindex') === '-1')
      expect(focusable.length).toBe(1)
    })
  })

  it('shows an error of the server at its field, until somebody changes it', async () => {
    const submit = vi.fn<SubmitFn>(async () => { throw new HttpError('Please check the form.', 'INVALID', 422, [{ field: 'email', code: 'taken', message: 'We know this one.' }]) })
    render(<FormRenderer form={form} submit={submit} />)
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    expect(await screen.findByText('We know this one.')).toBeTruthy()
    expect(screen.getByText('Please check the form.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'other@example.com' } })
    expect(screen.queryByText('We know this one.')).toBeNull()
  })

  it('shows what came back only in the form that it belongs to', () => {
    const back = { form: 'newsletter', errors: [{ field: 'email', code: 'type' as const, message: 'Not an address' }], values: { email: 'nobody' } }
    const submit = vi.fn<SubmitFn>(async () => ({ ok: true, id: '1' }))
    const { container, unmount } = render(<FormRenderer form={form} submit={submit} back={back} />)
    expect(screen.queryByText('Not an address')).toBeNull()
    expect(container.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe('')
    unmount()
    render(<FormRenderer form={{ ...form, id: 'newsletter' }} submit={submit} back={back} />)
    expect(screen.getByText('Not an address')).toBeTruthy()
  })

  it('shows an error that belongs to no field', async () => {
    render(<FormRenderer form={form} submit={async () => { throw new HttpError('That was too often.', 'RATE_LIMITED', 429) }} />)
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    expect(await screen.findByText('That was too often.')).toBeTruthy()
  })
})
