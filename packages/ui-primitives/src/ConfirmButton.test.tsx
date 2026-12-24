import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { ConfirmButton } from './ConfirmButton'
import { ToastProvider } from './Toast'

const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

describe('ConfirmButton', () => {
  it('asks first, and Cancel has the focus', async () => {
    const onConfirm = vi.fn()
    render(<ConfirmButton question="Delete this order?" description="You can't get it back." onConfirm={onConfirm}>Delete</ConfirmButton>)
    await press('Delete')
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this order?' })
    expect(dialog).toHaveAccessibleDescription("You can't get it back.")
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus())
    await expect(axe(dialog)).resolves.toHaveNoViolations()
    await press('Cancel')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('waits, closes and says that it has worked', async () => {
    let finish!: () => void
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    render(<ToastProvider><ConfirmButton question="Delete this order?" confirm="Yes, delete" done="Order deleted" onConfirm={onConfirm}>Delete</ConfirmButton></ToastProvider>)
    await press('Delete')
    await press('Yes, delete')
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toHaveAttribute('aria-busy', 'true')
    // Nobody closes it while it works.
    await press('Cancel')
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()

    await act(async () => finish())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await screen.findByText('Order deleted')).toBeTruthy()
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('stays open with the error, and forgets it the next time', async () => {
    render(<ConfirmButton question="Delete this order?" confirm="Yes, delete" onConfirm={async () => { throw new Error('It has been paid.') }}>Delete</ConfirmButton>)
    await press('Delete')
    await press('Yes, delete')
    expect(screen.getByRole('alert')).toHaveTextContent('It has been paid.')
    await press('Cancel')
    await press('Delete')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
