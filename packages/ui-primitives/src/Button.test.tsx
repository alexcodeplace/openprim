import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Button } from './Button'
import { useCall } from '@openprim/util/react'
import { ToastProvider } from './Toast'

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

  it('waits for a promise, ignores more clicks and says when it has worked', async () => {
    let finish!: () => void
    const onClick = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    render(<ToastProvider><Button done="Entry moved to the trash" onClick={onClick}>Trash</Button></ToastProvider>)
    const button = screen.getByRole('button', { name: 'Trash' })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()

    await act(async () => finish())
    expect(await screen.findByText('Entry moved to the trash')).toBeTruthy()
    expect(button).not.toHaveAttribute('aria-busy')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(2)
    await act(async () => finish())
  })

  it('says what went wrong, and nothing when somebody stopped it', async () => {
    const onClick = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new DOMException('stopped', 'AbortError')).mockRejectedValueOnce(new Error('You may not do this.'))
    render(<ToastProvider><Button done="Deleted" onClick={onClick}>Delete</Button></ToastProvider>)
    const button = screen.getByRole('button', { name: 'Delete' })
    await act(async () => { fireEvent.click(button) })
    expect(screen.queryByText('stopped')).toBeNull()
    await act(async () => { fireEvent.click(button) })
    expect(await screen.findByText('You may not do this.')).toBeTruthy()
    expect(screen.queryByText('Deleted')).toBeNull()
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
  })

  it('does not say that a form is saved when somebody has only sent it', () => {
    render(<ToastProvider><Button done="Saved">Copy</Button><form onSubmit={(event) => event.preventDefault()}><Button type="submit" done="Sent">Send</Button></form></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.queryByText('Sent')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.getByText('Saved')).toBeTruthy()
  })

  it('takes your words for an error without any, and for the button that closes the message', async () => {
    render(<ToastProvider texts={{ close: 'Schließen' }}><Button failed="Das ging nicht." onClick={async () => { throw new Error() }}>Speichern</Button></ToastProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Speichern' })) })
    expect(await screen.findByText('Das ging nicht.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Schließen' })).toBeTruthy()
  })

  describe('with a hook that has the error, too', () => {
    const refuse = async () => { throw new Error('You may not do this.') }
    function Delete({ shows }: { shows: boolean }) {
      const call = useCall(refuse)
      return <><Button onClick={() => call.run()}>Delete</Button>{shows && call.error ? <p>{call.error.message}</p> : null}</>
    }
    const click = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) }) }

    it.each([[true], [false]])('shows it once (the screen uses `error`: %s)', async (shows) => {
      render(<ToastProvider><Delete shows={shows} /></ToastProvider>)
      await click()
      expect(await screen.findAllByText('You may not do this.')).toHaveLength(1)
      expect(screen.queryAllByRole('button', { name: 'Dismiss notification' })).toHaveLength(shows ? 0 : 1)
    })

    it.each([[true, 0], [false, 1]])('without a ToastProvider the browser reports what nobody shows (the screen uses `error`: %s)', async (shows, reported) => {
      // Vitest listens too, and would fail the run.
      const others = process.listeners('unhandledRejection')
      process.removeAllListeners('unhandledRejection')
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        render(<Delete shows={shows} />)
        await click()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(unhandled).toHaveBeenCalledTimes(reported)
        expect(screen.queryAllByText('You may not do this.')).toHaveLength(shows ? 1 : 0)
      } finally {
        process.removeAllListeners('unhandledRejection')
        for (const other of others) process.on('unhandledRejection', other)
      }
    })
  })

  it('says at once that `done` needs a place for its message', () => {
    expect(() => render(<Button done="Saved">Save</Button>)).toThrow(/needs a <ToastProvider>/)
  })

  it('stays axe-clean for button markup', async () => {
    const { container } = render(<Button>Ship</Button>)
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
