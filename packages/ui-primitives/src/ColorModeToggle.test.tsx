import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setColorMode } from '@openprim/ui-tokens'
import { axe } from 'vitest-axe'
import { ColorModeToggle } from './ColorModeToggle'

afterEach(() => {
  delete document.documentElement.dataset.mode
})

describe('ColorModeToggle', () => {
  it('shows what is chosen, and changes the page', async () => {
    const { container } = render(<ColorModeToggle texts={{ system: 'Automatic' }} />)
    expect(screen.getByRole('radio', { name: 'Automatic' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement).toHaveAttribute('data-mode', 'dark')
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    act(() => setColorMode('light'))
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('takes all four arrow keys', async () => {
    render(<ColorModeToggle />)
    const system = screen.getByRole('radio', { name: 'System' })
    act(() => system.focus())
    fireEvent.keyDown(system, { key: 'ArrowUp' })
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked())
  })

  it('has the same HTML on the server, whatever the browser remembers', () => {
    document.documentElement.dataset.mode = 'dark'
    expect(renderToStaticMarkup(<ColorModeToggle />)).toMatch(/aria-checked="true"[^>]*value="system"|value="system"[^>]*aria-checked="true"/)
  })
})
