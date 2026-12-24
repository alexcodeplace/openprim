import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Field } from './Field'
import { Input } from './Input'
import { RadioGroup } from './RadioGroup'
import { Select } from './Select'

const country = (props?: { id?: string; 'aria-label'?: string }) => <Select options={[{ value: 'fr', label: 'France' }]} placeholder="Pick one" {...props} />
const plans = (props?: { 'aria-label'?: string }) => <RadioGroup options={[{ value: 'free', label: 'Free' }]} {...props} />

describe('Field', () => {
  it('wires label htmlFor to the control id for an accessible name', () => {
    render(
      <Field label="Username">
        <Input />
      </Field>,
    )
    const input = screen.getByRole('textbox', { name: 'Username' })
    expect(screen.getByText('Username').getAttribute('for')).toBe(input.getAttribute('id'))
  })

  it('sets aria-invalid on control and role=alert on error text (edge: error set)', () => {
    render(
      <Field label="Email" error="Invalid email">
        <Input />
      </Field>,
    )
    const input = screen.getByRole('textbox', { name: 'Email' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid email')
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id)
  })

  it.each([
    ['Select', 'combobox', country],
    ['RadioGroup', 'radiogroup', plans],
  ] as const)('gives its label, hint, error and required to a %s', (_name, role, control) => {
    render(
      <Field label="Choice" hint="You can change it later." error="Choose one." required>
        {control()}
      </Field>,
    )
    const element = screen.getByRole(role, { name: 'Choice' })
    expect(element).toHaveAccessibleDescription('You can change it later. Choose one.')
    expect(element).toHaveAttribute('aria-invalid', 'true')
    expect(element).toHaveAttribute('aria-required', 'true')
  })

  it('leaves out what the field does not have', () => {
    render(<><Field label="Country">{country()}</Field><Field label="Plan">{plans()}</Field></>)
    for (const element of [screen.getByRole('combobox', { name: 'Country' }), screen.getByRole('radiogroup', { name: 'Plan' })]) {
      for (const name of ['aria-describedby', 'aria-invalid', 'aria-required']) expect(element).not.toHaveAttribute(name)
    }
  })

  it('lets the control name itself', () => {
    render(<><Field label="Country">{country({ id: 'land', 'aria-label': 'Land' })}</Field><Field label="Plan">{plans({ 'aria-label': 'Tariff' })}</Field></>)
    expect(screen.getByRole('combobox', { name: 'Land' })).toHaveAttribute('id', 'land')
    expect(screen.getByRole('radiogroup', { name: 'Tariff' })).toBeTruthy()
  })

  it('gives its name to the control, and joins the texts of both', () => {
    render(
      <form data-testid="form">
        <Field label="Email" name="email"><Input defaultValue="ada@example.com" /></Field>
        <Field label="Country" name="country" hint="Where you live.">{<Select options={[{ value: 'fr', label: 'France' }]} defaultValue="fr" error="We don't send there." />}</Field>
      </form>,
    )
    expect(Object.fromEntries(new FormData(screen.getByTestId<HTMLFormElement>('form')))).toEqual({ email: 'ada@example.com', country: 'fr' })
    expect(screen.getByRole('combobox', { name: 'Country' })).toHaveAccessibleDescription("Where you live. We don't send there.")
  })

  it('connects hint text via aria-describedby', () => {
    render(
      <Field label="Password" hint="At least 8 characters">
        <Input type="password" />
      </Field>,
    )
    const input = screen.getByLabelText('Password')
    const hint = screen.getByText('At least 8 characters')
    expect(input.getAttribute('aria-describedby')).toContain(hint.id)
  })
})
