import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { Pagination } from './Pagination'

describe('Pagination', () => {
  it('renders a labelled nav with current page marked aria-current', () => {
    render(<Pagination page={2} pageCount={5} onPageChange={() => {}} />)
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeTruthy()
    expect(screen.getByText('2 / 5').getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('button', { name: 'First page' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Last page' })).toBeNull()
  })

  it('emits the next/previous page on click', () => {
    const onPageChange = vi.fn()
    render(<Pagination page={2} pageCount={5} onPageChange={onPageChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onPageChange).toHaveBeenCalledWith(3)
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(onPageChange).toHaveBeenCalledWith(1)
  })

  it('disables prev at first page and next at last page (edge: bounds)', () => {
    const { rerender } = render(<Pagination page={1} pageCount={3} onPageChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    rerender(<Pagination page={3} pageCount={3} onPageChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  it('takes your words', () => {
    render(<Pagination page={2} pageCount={3} onPageChange={() => {}} showBoundaryControls label="Seiten" texts={{ previous: 'Zurück', next: 'Weiter', first: 'Erste', firstPage: 'Erste Seite', last: 'Letzte', lastPage: 'Letzte Seite', page: (page, count) => `Seite ${page} von ${count}` }} />)
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Erste Seite', 'Zurück', 'Weiter', 'Letzte Seite'])
    expect(screen.getByRole('status')).toHaveTextContent('Seite 2 von 3')
  })

  it('supports opting into first and last controls and announces the new current page', () => {
    const onPageChange = vi.fn()
    const { rerender } = render(<Pagination page={2} pageCount={3} onPageChange={onPageChange} showBoundaryControls />)
    const first = screen.getByRole('button', { name: 'First page' })
    const last = screen.getByRole('button', { name: 'Last page' })
    fireEvent.click(first)
    fireEvent.click(last)
    expect(onPageChange.mock.calls).toEqual([[1], [3]])

    rerender(<Pagination page={1} pageCount={3} onPageChange={onPageChange} showBoundaryControls />)
    expect(first).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    rerender(<Pagination page={3} pageCount={3} onPageChange={onPageChange} showBoundaryControls />)
    expect(last).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Page 3 of 3')
    expect(screen.getByText('3 / 3')).toHaveAttribute('aria-current', 'page')
  })
})
