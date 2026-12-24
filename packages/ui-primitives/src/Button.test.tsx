import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Button } from './Button'

describe('Button', () => {
  it('renders its children as a button', () => {
    render(<Button>Click</Button>)
    expect(screen.getByRole('button', { name: 'Click' })).toBeDefined()
  })
  it('applies token classes from props (no raw values)', () => {
    render(<Button tone="accent">Go</Button>)
    const btn = screen.getByRole('button', { name: 'Go' })
    expect(btn.className).toContain('bg-[var(--openprim-accent-9)]')
    expect(btn.className).toContain('hover:ui:bg-[var(--openprim-accent-10)]')
    expect(btn.className).toContain('focus-visible:ui:outline-[color:var(--openprim-focus-ring-color)]')
    // no inline style escape hatch
    expect(btn.getAttribute('style')).toBeNull()
  })
  it('keeps surface and danger tones in their own ramp families', () => {
    const { rerender } = render(<Button tone="surface">Surface</Button>)
    let button = screen.getByRole('button', { name: 'Surface' })
    expect(button.className).toContain('bg-[var(--openprim-neutral-3)]')
    expect(button.className).toContain('text-[var(--openprim-neutral-12)]')
    expect(button.className).not.toContain('bg-[var(--openprim-accent-9)]')

    rerender(<Button tone="danger">Danger</Button>)
    button = screen.getByRole('button', { name: 'Danger' })
    expect(button.className).toContain('bg-[var(--openprim-danger-9)]')
    expect(button.className).toContain('text-[var(--openprim-danger-contrast)]')
    expect(button.className).not.toContain('bg-[var(--openprim-accent-9)]')
  })

  it('takes a class of the app, and gives its own classes no weight against it', () => {
    render(<Button className="w-full rounded-full">Wide</Button>)
    const button = screen.getByRole('button', { name: 'Wide' })
    expect(button).toHaveClass('w-full', 'rounded-full')
    for (const name of button.className.split(' ').slice(0, -2)) expect(name).toMatch(/(^|:)ui:/)
  })

  it('forwards click + native button attrs', () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick} disabled>X</Button>)
    const btn = screen.getByRole('button', { name: 'X' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    // disabled buttons don't fire click
    expect(onClick).not.toHaveBeenCalled()
  })
  it('defaults to type="button" so it cannot submit a form implicitly', () => {
    render(<Button>Safe</Button>)
    const btn = screen.getByRole('button', { name: 'Safe' }) as HTMLButtonElement
    expect(btn.type).toBe('button')
  })
  it('respects an explicit type="submit"', () => {
    render(<Button type="submit">Send</Button>)
    const btn = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect(btn.type).toBe('submit')
  })
  it('does not force a type attribute onto asChild elements', () => {
    render(<Button asChild><a href="/x">Nav</a></Button>)
    expect(screen.getByRole('link', { name: 'Nav' }).getAttribute('type')).toBeNull()
  })
  it('renders asChild via Slot', () => {
    render(<Button asChild><a href="/x">Link</a></Button>)
    const link = screen.getByRole('link', { name: 'Link' })
    expect(link.className).toContain('rounded')
  })

  it('stays axe-clean for button markup', async () => {
    const { container } = render(<Button>Ship</Button>)
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
