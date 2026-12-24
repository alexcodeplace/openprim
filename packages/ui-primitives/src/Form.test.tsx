import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Button } from './Button'
import { Checkbox } from './Checkbox'
import { Combobox } from './Combobox'
import { Field } from './Field'
import { Form, type FormProps } from './Form'
import { Input } from './Input'
import { RadioGroup } from './RadioGroup'
import { Select } from './Select'
import { useCall } from '@openprim/util/react'
import { ToastProvider } from './Toast'

const refusal = (message: string, fields: { field: string; message: string }[] = []) => Object.assign(new Error(message), { fields })

function Address(props: Partial<FormProps>) {
  return (
    <Form aria-label="Address" onSubmit={() => undefined} {...props}>
      <Field label="Email" name="email"><Input defaultValue="ada@example" /></Field>
      <Select label="Country" name="country" options={[{ value: 'fr', label: 'France' }]} defaultValue="fr" />
      <Checkbox label="I accept the terms" name="terms" />
      <Button type="submit">Save</Button>
    </Form>
  )
}
const save = async () => { await act(async () => { fireEvent.submit(screen.getByRole('form')) }) }

describe('Form', () => {
  it('gives you the values, waits, and says that it has worked', async () => {
    let finish!: () => void
    const onSubmit = vi.fn((_data: FormData) => new Promise<void>((resolve) => { finish = resolve }))
    const { container } = render(<Address onSubmit={onSubmit} done="Address saved" />)
    fireEvent.submit(screen.getByRole('form'))
    fireEvent.submit(screen.getByRole('form'))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(Object.fromEntries(onSubmit.mock.calls[0]![0])).toEqual({ email: 'ada@example', country: 'fr' })
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true')

    await act(async () => finish())
    expect(screen.getByRole('status')).toHaveTextContent('Address saved')
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-busy')
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('shows an error at the field with its name, and gives it the focus', async () => {
    const onSubmit = vi.fn<() => Promise<void>>().mockRejectedValueOnce(refusal('Please check the form.', [
      { field: 'terms', message: 'Please accept the terms.' },
      { field: 'country', message: "We don't send there." },
      { field: 'vat', message: 'This number is not known.' },
    ])).mockResolvedValue()
    render(<Address onSubmit={onSubmit} />)
    await save()
    const country = screen.getByRole('combobox', { name: 'Country' })
    expect(country).toHaveAccessibleDescription("We don't send there.")
    expect(country).toHaveAttribute('aria-invalid', 'true')
    expect(country).toHaveFocus()
    expect(screen.getByRole('checkbox')).toHaveAccessibleDescription('Please accept the terms.')
    // Nobody has a field for it, so it stands in the message.
    expect(screen.getByText('Please check the form. This number is not known.')).toHaveAttribute('role', 'alert')

    await save()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(country).not.toHaveAttribute('aria-invalid')
  })

  it('gives the focus to the field itself, and in a group to what is chosen', async () => {
    const onSubmit = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(refusal('Please check the form.', [{ field: 'authors', message: 'One is enough.' }]))
      .mockRejectedValueOnce(refusal('Please check the form.', [{ field: 'plan', message: 'This one is gone.' }]))
    const plans = [{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro' }]
    render(
      <Form aria-label="Entry" onSubmit={onSubmit}>
        <Combobox label="Authors" name="authors" multiple options={plans} defaultValue={plans} />
        <RadioGroup label="Plan" name="plan" options={plans} defaultValue="pro" />
      </Form>,
    )
    await save()
    expect(screen.getByRole('combobox', { name: 'Authors' })).toHaveFocus()
    await save()
    expect(screen.getByRole('radio', { name: 'Pro' })).toHaveFocus()
  })

  it('shows an error without a field, and nothing when somebody stopped it', async () => {
    const onSubmit = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('There was no answer.')).mockRejectedValueOnce(new DOMException('stopped', 'AbortError'))
    render(<Address onSubmit={onSubmit} />)
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('There was no answer.')
    await save()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('leaves the message to a screen that shows it, and keeps the texts at the fields', async () => {
    function Screen() {
      const call = useCall(async () => { throw refusal('Please check the form.', [{ field: 'terms', message: 'Please accept the terms.' }]) })
      return <>{call.error ? <p>{call.error.message}</p> : null}<Address onSubmit={() => call.run()} /></>
    }
    render(<Screen />)
    await save()
    expect(screen.getAllByText('Please check the form.')).toHaveLength(1)
    // The one at the field.
    expect(screen.getByRole('alert')).toHaveTextContent('Please accept the terms.')
    expect(screen.getByRole('checkbox')).toHaveAccessibleDescription('Please accept the terms.')
  })

  it('says as a toast what went wrong when the form is gone', async () => {
    let refuse!: (reason: Error) => void
    const onSubmit = () => new Promise<void>((_resolve, reject) => { refuse = reject })
    const { rerender } = render(<ToastProvider><Address onSubmit={onSubmit} /></ToastProvider>)
    await save()
    rerender(<ToastProvider><p>Next page</p></ToastProvider>)
    await act(async () => refuse(new Error('Not saved.')))
    expect(await screen.findByText('Not saved.')).toBeTruthy()
  })

  it('takes an error that is thrown at once, and says that it worked as a toast when there are toasts', async () => {
    const onSubmit = vi.fn<() => void>().mockImplementationOnce(() => { throw new Error('Please choose a file.') })
    render(<ToastProvider><Address onSubmit={onSubmit} done="Saved" /></ToastProvider>)
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Please choose a file.')
    await save()
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('leaves the event of a form inside another one to that form', async () => {
    const outer = vi.fn()
    const inner = vi.fn()
    // In a browser this happens with a dialog, whose HTML stands elsewhere.
    render(<Form aria-label="Outer" onSubmit={outer}><div data-testid="place" /></Form>)
    render(<Form aria-label="Inner" onSubmit={inner}><Button type="submit">Send</Button></Form>, { container: screen.getByTestId('place') })
    await act(async () => { fireEvent.submit(screen.getByRole('form', { name: 'Inner' })) })
    expect(inner).toHaveBeenCalledOnce()
    expect(outer).not.toHaveBeenCalled()
  })
})
