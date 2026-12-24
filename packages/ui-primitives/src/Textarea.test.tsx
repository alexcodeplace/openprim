import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Field } from './Field'
import { Textarea } from './Textarea'

describe('Textarea', () => {
  it('associates with Field label for an accessible name', () => {
    render(
      <Field label="Bio">
        <Textarea />
      </Field>,
    )
    const textarea = screen.getByRole('textbox', { name: 'Bio' })
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(screen.getByText('Bio').getAttribute('for')).toBe(textarea.getAttribute('id'))
  })

  it('gives the new text', () => {
    const onValueChange = vi.fn()
    render(<Textarea aria-label="Bio" onValueChange={onValueChange} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Bio' }), { target: { value: 'Hello' } })
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('Hello')
  })

  it('marks invalid state via aria-invalid (edge: explicit invalid prop)', () => {
    render(<Textarea aria-label="Notes" invalid />)
    expect(screen.getByRole('textbox', { name: 'Notes' }).getAttribute('aria-invalid')).toBe('true')
  })
})
