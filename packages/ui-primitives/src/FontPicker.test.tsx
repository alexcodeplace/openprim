import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { FontPicker } from './FontPicker'

const fonts = [
  { id: 'sans', label: 'Sans Serif', stack: 'ui-sans-serif, system-ui, sans-serif' },
  { id: 'mono', label: 'Monospace', stack: 'ui-monospace, monospace' },
]

describe('FontPicker', () => {
  it('exposes combobox with accessible name and fires onValueChange with the font stack', async () => {
    const onValueChange = vi.fn()
    render(<FontPicker fonts={fonts} onValueChange={onValueChange} aria-label="Body font" />)
    const trigger = screen.getByRole('combobox', { name: 'Body font' })
    expect(trigger).toBeTruthy()
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const mono = await screen.findByRole('option', { name: 'Monospace' })
    expect(screen.getByText('Monospace').style.fontFamily).toBe('ui-monospace, monospace')
    fireEvent.keyDown(mono, { key: 'Enter' })
    await waitFor(() => {
      expect(onValueChange).toHaveBeenCalledWith('ui-monospace, monospace')
    })
  })

  it('stays axe-clean through the select trigger path', async () => {
    const { container } = render(<FontPicker fonts={fonts} onValueChange={() => {}} aria-label="Body font" />)
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
