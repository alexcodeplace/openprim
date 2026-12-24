import { describe, expect, it } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './Dialog'

describe('Dialog', () => {
  it('shows content only after the trigger is activated', () => {
    render(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>Panel</DialogContent>
      </Dialog>,
    )
    expect(screen.queryByText('Panel')).toBeNull()
    fireEvent.click(screen.getByText('Open'))
    expect(screen.getByText('Panel')).toBeDefined()
  })

  it('exposes a title/description path so the dialog has an accessible name', () => {
    render(
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Menu</DialogTitle>
          <DialogDescription>Site navigation</DialogDescription>
          Panel
        </DialogContent>
      </Dialog>,
    )
    // Radix wires aria-labelledby/aria-describedby to these — without the
    // exports the dialog renders with no accessible name (a11y hard-floor).
    expect(screen.getByRole('dialog', { name: 'Menu' })).toBeDefined()
  })

  it('takes a class of the app, and gives its own classes no weight against it', () => {
    render(<Dialog defaultOpen><DialogContent className="w-full"><DialogTitle className="text-2xl">Menu</DialogTitle></DialogContent></Dialog>)
    for (const element of [screen.getByRole('dialog'), screen.getByText('Menu')]) {
      const classes = element.className.split(' ')
      expect(['w-full', 'text-2xl']).toContain(classes.pop())
      for (const name of classes) expect(name).toMatch(/(^|:)ui:/)
    }
  })

  it('uses token-backed overlay/content chrome and stays axe-clean', async () => {
    const { container } = render(
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Menu</DialogTitle>
          <DialogDescription>Site navigation</DialogDescription>
          Panel
        </DialogContent>
      </Dialog>,
    )
    expect(screen.getByRole('dialog').className).toContain('shadow-[var(--openprim-shadow-lg)]')
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
