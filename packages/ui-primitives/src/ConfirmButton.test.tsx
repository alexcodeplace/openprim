import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { useRef, useState } from 'react'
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

describe('ConfirmButton that deletes the row it stands in', () => {
  /** `later` gets what takes the row out of the list. Without it, that happens at once. */
  function Orders({ later, heading = false }: { later?(go: () => void): void; heading?: boolean }) {
    const [orders, setOrders] = useState(['A', 'B', 'C'])
    const title = useRef<HTMLHeadingElement>(null)
    const remove = async (order: string) => {
      const go = () => setOrders((all) => all.filter((each) => each !== order))
      if (later) later(go)
      else go()
    }
    return (
      <section>
        <h2 ref={title}>Orders</h2>
        <ul>
          {orders.map((order) => (
            <li key={order}>
              Order {order} <ConfirmButton question="Delete it?" confirm="Yes" focusAfter={heading ? title : undefined} onConfirm={() => remove(order)}>{`Delete ${order}`}</ConfirmButton>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  const remove = async (order: string) => {
    await press(`Delete ${order}`)
    await press('Yes')
  }
  const row = (order: string) => screen.getByText(`Order ${order}`)

  it.each([[false, 'at once'], [true, 'when the list has loaded again']])('goes on at the next row, then at the one before, then at the list (later: %s, %s)', async (later) => {
    render(<Orders later={later ? (go) => setTimeout(() => act(go), 20) : undefined} />)
    await remove('B')
    await waitFor(() => expect(row('C')).toHaveFocus())
    await remove('C')
    await waitFor(() => expect(row('A')).toHaveFocus())
    await remove('A')
    await waitFor(() => expect(screen.getByRole('list')).toHaveFocus())
  })

  it('goes on where the app says', async () => {
    render(<Orders heading />)
    await remove('A')
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Orders' })).toHaveFocus())
  })

  it('leaves somebody alone who is somewhere else already', async () => {
    let takeOut!: () => void
    render(<><Orders later={(go) => { takeOut = go }} /><input aria-label="Search" /></>)
    await remove('A')
    // The dialog gives the focus back a moment after it has closed. Nobody is faster than that.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete A' })).toHaveFocus())
    act(() => screen.getByRole('textbox', { name: 'Search' }).focus())
    act(() => takeOut())
    expect(screen.queryByText('Order A')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()
  })
})
