import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { DataTable, type DataTableColumn } from './DataTable'

interface Row {
  id: string
  name: string
  amount: number | null
}

const rows: Row[] = [
  { id: '1', name: 'Charlie', amount: 30 },
  { id: '2', name: 'alice', amount: 10 },
  { id: '3', name: 'Bob', amount: null },
]

const columns: Array<DataTableColumn<Row>> = [
  { id: 'name', header: 'Name' },
  { id: 'amount', header: 'Amount' },
]

function bodyCellTexts(column = 0): string[] {
  const table = screen.getByRole('table')
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[column]?.textContent ?? '')
}

describe('DataTable core', () => {
  it('renders rows as given without options (no search, plain headers, no handles, no pagination)', () => {
    render(<DataTable caption="People" columns={columns} rows={rows} />)
    expect(screen.getByRole('table', { name: 'People' })).toBeDefined()
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(within(screen.getByRole('columnheader', { name: 'Name' })).queryByRole('button')).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('shows that it loads, that it failed with a way to try again, and that there is nothing', () => {
    const reload = vi.fn()
    const table = (query: Partial<{ items: Row[]; loading: boolean; error: Error | null }>) => (
      <DataTable caption="People" columns={columns} query={{ items: [], loading: false, error: null, reload, ...query }} emptyState="Nothing here." />
    )
    const { rerender, container } = render(table({ loading: true }))
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('table')).toBeNull()

    rerender(table({ error: new Error('boom') }))
    expect(screen.getByRole('alert')).toHaveTextContent("People couldn't loadboom")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reload).toHaveBeenCalledTimes(1)

    rerender(table({}))
    expect(screen.getByText('Nothing here.')).toBeDefined()
  })

  it('keeps the old rows while it asks again, and when that fails', () => {
    const table = (query: { loading: boolean; error: Error | null }) => <DataTable caption="People" columns={columns} query={{ items: rows, ...query }} />
    const { rerender } = render(table({ loading: true, error: null }))
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    rerender(table({ loading: false, error: new Error('offline') }))
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    expect(screen.getByRole('alert')).toHaveTextContent('offline')
  })

  it('has a button for the next page when the list has one', () => {
    const loadMore = vi.fn()
    render(<DataTable caption="People" columns={columns} query={{ items: rows, loading: false, error: null, hasMore: true, loadMore }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(loadMore).toHaveBeenCalledOnce()
  })

  it('takes your words for what screen readers say', () => {
    const texts = { results: (count: number) => `${count} Treffer`, resize: (column: string) => `Breite von ${column}`, empty: 'Nichts gefunden.' }
    render(<DataTable caption="People" columns={columns} rows={rows} search="Suchen" resizable texts={texts} pageSize={1} pagination={{ label: 'Seiten', texts: { next: 'Weiter' } }} />)
    expect(screen.getByRole('status')).toHaveTextContent('3 Treffer')
    expect(screen.getAllByRole('separator')[0]).toHaveAccessibleName(/^Breite von /)
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Suchen' }), { target: { value: 'zzz' } })
    expect(screen.getByText('Nichts gefunden.')).toBeTruthy()
  })

  it('takes what useLoad and TanStack Query give back', () => {
    const { rerender } = render(<DataTable caption="People" columns={columns} query={{ data: rows, loading: false, error: null }} />)
    expect(bodyCellTexts()).toHaveLength(3)
    rerender(<DataTable caption="People" columns={columns} query={{ data: rows.slice(1), isPending: false, isError: false, refetch: () => {} }} />)
    expect(bodyCellTexts()).toHaveLength(2)
  })

  it('takes the name of the property with the ID, or a function, and says when it is missing', () => {
    const errors = [{ code: 'A', status: 404 }, { code: 'B', status: null }]
    const cells = [{ id: 'code', header: 'Code' }, { id: 'status', header: 'Status', cell: ({ status }: { status: number | null }) => status ?? 'None' }]
    const { rerender } = render(<DataTable caption="Errors" rows={errors} rowId="code" columns={cells} />)
    expect(bodyCellTexts(1)).toEqual(['404', 'None'])
    rerender(<DataTable caption="Errors" rows={errors} rowId={(row) => `error-${row.code}`} columns={cells} />)
    expect(bodyCellTexts()).toEqual(['A', 'B'])
    expect(() => render(<DataTable caption="Errors" rows={errors} columns={cells} />)).toThrow(/no "id"\. Pass rowId/)
  })

  it('has no axe violations with all options', async () => {
    const { container } = render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        sortable
        search={{ manual: true, resultCount: 12, onSubmit() {} }}
        resizable
        pageSize={2}
        pagination={{ showBoundaryControls: true }}
        selection={{ getRowLabel: (row) => `Select ${row.name}` }}
      />,
    )
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})

describe('sortable', () => {
  it('cycles asc → desc → none via the header button, aria-sort tracks, nulls sort last (edge: case-insensitive compare, null amount)', () => {
    render(
      <DataTable caption="People" columns={columns} rows={rows} sortable />,
    )
    const nameButton = within(screen.getByRole('columnheader', { name: 'Name' })).getByRole('button')

    fireEvent.click(nameButton)
    expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe('ascending')
    expect(bodyCellTexts()).toEqual(['alice', 'Bob', 'Charlie'])

    fireEvent.click(nameButton)
    expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe('descending')
    expect(bodyCellTexts()).toEqual(['Charlie', 'Bob', 'alice'])

    fireEvent.click(nameButton)
    expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe('none')
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])

    const amountButton = within(screen.getByRole('columnheader', { name: 'Amount' })).getByRole('button')
    fireEvent.click(amountButton)
    expect(bodyCellTexts(1)).toEqual(['10', '30', ''])
  })

  it('sorts nulls last in BOTH directions and keeps equal keys stable (edge: descending null-last)', () => {
    const dup: Row[] = [...rows, { id: '4', name: 'Charlie', amount: 20 }]
    render(
      <DataTable caption="People" columns={columns} rows={dup} sortable />,
    )
    const amountButton = within(screen.getByRole('columnheader', { name: 'Amount' })).getByRole('button')
    fireEvent.click(amountButton)
    fireEvent.click(amountButton)
    expect(bodyCellTexts(1)).toEqual(['30', '20', '10', ''])

    const nameButton = within(screen.getByRole('columnheader', { name: 'Name' })).getByRole('button')
    fireEvent.click(nameButton)
    expect(bodyCellTexts()).toEqual(['alice', 'Bob', 'Charlie', 'Charlie'])
    expect(bodyCellTexts(1).slice(2)).toEqual(['30', '20'])
  })

  it('sorts dates and amounts by their value', () => {
    const orders = [
      { id: 'a', placed: new Date('2026-01-02T00:00:00Z'), total: 1000n },
      { id: 'b', placed: new Date('2026-03-01T00:00:00Z'), total: 90n },
      { id: 'c', placed: new Date('2025-12-30T00:00:00Z'), total: 200n },
    ]
    render(<DataTable caption="Orders" rows={orders} columns={[{ id: 'id', header: 'Order' }, { id: 'placed', header: 'Placed' }, { id: 'total', header: 'Total' }]} sortable />)
    fireEvent.click(screen.getByRole('button', { name: 'Placed' }))
    expect(bodyCellTexts()).toEqual(['c', 'a', 'b'])
    fireEvent.click(screen.getByRole('button', { name: 'Total' }))
    expect(bodyCellTexts()).toEqual(['b', 'c', 'a'])
  })

  it('sorts by every column that has something to sort by, unless the column says no', () => {
    const more: Array<DataTableColumn<Row>> = [
      { id: 'name', header: 'Name' },
      { id: 'amount', header: 'Amount', sortable: false },
      { id: 'actions', header: 'Actions', cell: () => <button type="button">Open</button> },
      { id: 'first', header: 'First letter', cell: (row) => row.name[0], sortValue: (row) => row.name[0]! },
    ]
    const { rerender } = render(<DataTable caption="People" columns={more} rows={rows} sortable />)
    const sorts = (name: string) => within(screen.getByRole('columnheader', { name })).queryByRole('button') !== null
    expect(['Name', 'Amount', 'Actions', 'First letter'].map(sorts)).toEqual([true, false, false, true])

    rerender(<DataTable caption="People" columns={[{ id: 'name', header: 'Name', sortable: true }, { id: 'amount', header: 'Amount' }]} rows={rows} />)
    expect(['Name', 'Amount'].map(sorts)).toEqual([true, false])
  })

  it('manual mode never reorders rows but emits onSortChange (server-side sorting)', () => {
    const onSortChange = vi.fn()
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        sortable={{ manual: true, onSortChange }}
      />,
    )
    fireEvent.click(within(screen.getByRole('columnheader', { name: 'Name' })).getByRole('button'))
    expect(onSortChange).toHaveBeenCalledWith({ columnId: 'name', direction: 'asc' })
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
  })
})

describe('search', () => {
  it('filters across columns case-insensitively and announces the result count (edge: no matches shows empty state)', () => {
    render(
      <DataTable caption="People" columns={columns} rows={rows} search />,
    )
    const input = screen.getByRole('searchbox', { name: 'Search' })

    fireEvent.change(input, { target: { value: 'ali' } })
    expect(bodyCellTexts()).toEqual(['alice'])
    expect(screen.getByRole('status').textContent).toBe('1 results')

    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText('No results.')).toBeDefined()
  })

  it('manual mode leaves rows untouched and emits onQueryChange; searchValue "" opts a column out', () => {
    const onQueryChange = vi.fn()
    const { rerender } = render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        search={{ manual: true, onQueryChange }}
      />,
    )
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ali' } })
    expect(onQueryChange).toHaveBeenCalledWith('ali')
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])

    const optOut: Array<DataTableColumn<Row>> = [
      { id: 'name', header: 'Name', searchValue: () => '' },
      { id: 'amount', header: 'Amount' },
    ]
    rerender(
      <DataTable caption="People" columns={optOut} rows={rows} search={{ defaultQuery: 'alice' }} />,
    )
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('submits the draft separately and announces only the server count or current async state', () => {
    const onQueryChange = vi.fn()
    const onSubmit = vi.fn()
    const search = { manual: true, resultCount: 47, onQueryChange, onSubmit, submitLabel: 'Search posts' }
    const renderTable = (state: { loading?: boolean; error?: string } = {}) => (
      <DataTable caption="People" columns={columns} query={{ items: rows, loading: false, error: null, ...state }} search={search} />
    )
    const { rerender } = render(renderTable())
    const input = screen.getByRole('searchbox')
    const button = screen.getByRole('button', { name: 'Search posts' })
    const status = screen.getByRole('status')

    fireEvent.change(input, { target: { value: 'alice' } })
    expect(onQueryChange).toHaveBeenCalledWith('alice')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    expect(status).toHaveTextContent('47 results')

    const form = input.closest('form')
    expect(form).not.toBeNull()
    if (!form) throw new Error('Expected a search form')
    expect(button).toHaveAttribute('type', 'submit')
    fireEvent.submit(form)
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('alice')

    rerender(renderTable({ loading: true }))
    expect(input).toBeDisabled()
    expect(button).toBeDisabled()
    expect(status.closest('[aria-busy="true"]')).toBeNull()
    expect(status).toHaveTextContent('Loading results')
    expect(status).not.toHaveTextContent('47')
    fireEvent.submit(form)
    expect(onSubmit).toHaveBeenCalledTimes(1)

    rerender(renderTable({ error: 'The search failed.' }))
    expect(screen.getAllByRole('status')).toEqual([status])
    expect(status).toHaveTextContent('The search failed.')
    expect(status).not.toHaveTextContent('47')
  })
})

describe('selection', () => {
  const getRowLabel = (row: Row) => `Select ${row.name}`
  const isRowDisabled = (row: Row) => row.amount === null

  it('selects only enabled rows on the visible page and clears on page changes', () => {
    const onSelectionChange = vi.fn()
    const selection = { getRowLabel, isRowDisabled, onSelectionChange, selectAllLabel: 'Select this page' }
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={[rows[0]!, rows[2]!, rows[1]!]}
        selection={selection}
        pageSize={2}
      />,
    )
    const header = screen.getByRole('checkbox', { name: 'Select this page' })
    expect(screen.getByRole('checkbox', { name: 'Select Bob' })).toBeDisabled()
    expect(screen.queryByRole('checkbox', { name: 'Select alice' })).toBeNull()

    fireEvent.click(header)
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set(['1']))
    expect(header).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set())
    expect(screen.getByRole('checkbox', { name: 'Select alice' })).not.toBeChecked()
  })

  it('keeps the controlled checkbox state until the caller accepts an ordinary change', () => {
    const onSelectionChange = vi.fn()
    function table(selectedRowIds: ReadonlySet<string>) {
      return (
        <DataTable
          caption="People"
          columns={columns}
          rows={rows}
          selection={{ getRowLabel, isRowDisabled, onSelectionChange, selectedRowIds }}
        />
      )
    }
    const { rerender } = render(table(new Set(['1'])))
    const header = screen.getByRole('checkbox', { name: 'Select all rows on this page' })
    const charlie = screen.getByRole('checkbox', { name: 'Select Charlie' })
    expect(header).toBePartiallyChecked()
    expect(header).toHaveAttribute('aria-checked', 'mixed')
    charlie.focus()
    expect(charlie).toHaveFocus()

    fireEvent.click(header)
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set(['1', '2']))
    expect(header).toBePartiallyChecked()
    rerender(table(new Set(['1', '2'])))
    expect(header).toBeChecked()
    fireEvent.click(header)
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set())
  })

  it('preserves selected IDs through same-scope sorting, prunes missing and disabled rows, and clears on scope change', () => {
    const onSelectionChange = vi.fn()
    const defaultSelectedRowIds = new Set(['1', '2', 'unknown'])
    function table(visibleRows: Row[], selectionScopeKey = 'posts') {
      return (
        <DataTable
          caption="People"
          columns={columns}
          rows={visibleRows}
          sortable
          selection={{ getRowLabel, isRowDisabled, onSelectionChange, defaultSelectedRowIds, selectionScopeKey }}
        />
      )
    }
    const { rerender } = render(table(rows), { reactStrictMode: true })
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(new Set(['1', '2']))
    onSelectionChange.mockClear()
    fireEvent.click(within(screen.getByRole('columnheader', { name: 'Name' })).getByRole('button'))
    expect(screen.getByRole('checkbox', { name: 'Select alice' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).toBeChecked()
    expect(onSelectionChange).not.toHaveBeenCalled()

    rerender(table([{ ...rows[0]!, amount: null }, rows[1]!]))
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).toBeDisabled()
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set(['2']))
    rerender(table(rows))
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).not.toBeChecked()

    rerender(table([rows[0]!, rows[2]!]))
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Charlie' }))
    rerender(table(rows, 'drafts'))
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).not.toBeChecked()
    expect(onSelectionChange).toHaveBeenLastCalledWith(new Set())
  })

  it('reports an invalid controlled selection once across equivalent rerenders', () => {
    const onSelectionChange = vi.fn()
    function table() {
      return (
        <DataTable
          caption="People"
          columns={columns}
          rows={rows}
          selection={{ getRowLabel, isRowDisabled, onSelectionChange, selectedRowIds: new Set(['1', '3', 'unknown']) }}
        />
      )
    }
    const { rerender } = render(table())
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(new Set(['1']))
    expect(screen.getByRole('checkbox', { name: 'Select Bob' })).not.toBeChecked()
    rerender(table())
    expect(onSelectionChange).toHaveBeenCalledTimes(1)
  })

  it('retains a same-scope selection while replacement rows are loading', () => {
    const onSelectionChange = vi.fn()
    const selection = { defaultSelectedRowIds: new Set(['1']), onSelectionChange }
    function table(loading = false) {
      return (
        <DataTable
          caption="People"
          columns={columns}
          query={{ items: loading ? [] : rows, loading, error: null }}
          selection={selection}
        />
      )
    }
    const { rerender } = render(table())
    rerender(table(true))
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(onSelectionChange).not.toHaveBeenCalled()
    rerender(table())
    expect(screen.getByRole('checkbox', { name: 'Select Charlie' })).toBeChecked()
  })

  it('rejects duplicate row IDs before selection can target the wrong row', () => {
    expect(() => render(
      <DataTable
        caption="People"
        columns={columns}
        rows={[...rows, { ...rows[0]!, name: 'Another Charlie' }]}
        selection={{ getRowLabel }}
        pageSize={2}
      />,
    )).toThrow(/duplicate row id/i)
  })
})

describe('resizable', () => {
  it('resizes via keyboard arrows on the separator handle, clamps at minWidth, reports widths (WCAG 2.5.7 dragging alternative)', () => {
    const onWidthsChange = vi.fn()
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        resizable={{ defaultWidths: { name: 120 }, onWidthsChange }}
      />,
    )
    const handle = screen.getByRole('separator', { name: 'Resize Name column' })
    expect(handle.getAttribute('aria-valuenow')).toBe('120')

    const rtl = document.documentElement.dir === 'rtl'
    fireEvent.keyDown(handle, { key: rtl ? 'ArrowLeft' : 'ArrowRight' })
    expect(onWidthsChange).toHaveBeenCalledWith({ name: 136 })
    expect(screen.getByRole('separator', { name: 'Resize Name column' }).getAttribute('aria-valuenow')).toBe('136')

    for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: rtl ? 'ArrowRight' : 'ArrowLeft' })
    expect(screen.getByRole('separator', { name: 'Resize Name column' }).getAttribute('aria-valuenow')).toBe('48')

    const table = screen.getByRole('table')
    const col = table.querySelector('colgroup col')
    expect((col as HTMLElement).style.width).toBe('48px')
    expect(table.className).toContain('table-fixed')
  })

  it('resizes with pointer movement toward inline end and clamps at the minimum', () => {
    const onWidthsChange = vi.fn()
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        resizable={{ defaultWidths: { name: 120 }, onWidthsChange }}
      />,
    )
    const handle = screen.getByRole('separator', { name: 'Resize Name column' })
    expect(handle).toHaveClass('end-0')
    const towardsEnd = document.documentElement.dir === 'rtl' ? -1 : 1

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100 + 32 * towardsEnd })
    expect(handle).toHaveAttribute('aria-valuenow', '152')
    expect(onWidthsChange).toHaveBeenCalledWith({ name: 152 })

    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100 - 88 * towardsEnd })
    expect(handle).toHaveAttribute('aria-valuenow', '48')
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100 })
    expect(handle).toHaveAttribute('aria-valuenow', '48')
  })

  it('resizes according to local layout direction and keeps that direction during a drag', () => {
    const rtl = document.documentElement.dir === 'rtl'
    render(
      <div data-testid="resize-layout" dir={rtl ? 'ltr' : 'rtl'}>
        <DataTable
          caption="People"
          columns={columns}
          rows={rows}
          resizable={{ defaultWidths: { name: 120 } }}
        />
      </div>,
    )
    const handle = screen.getByRole('separator', { name: 'Resize Name column' })
    fireEvent.keyDown(handle, { key: rtl ? 'ArrowRight' : 'ArrowLeft' })
    expect(handle).toHaveAttribute('aria-valuenow', '136')

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100 })
    screen.getByTestId('resize-layout').dir = rtl ? 'rtl' : 'ltr'
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: rtl ? 116 : 84 })
    expect(handle).toHaveAttribute('aria-valuenow', '152')
  })

  it('has the handle beside the button for sorting, so a drag does not sort', () => {
    render(<DataTable caption="People" columns={columns} rows={rows} sortable resizable />)
    const handle = screen.getByRole('separator', { name: 'Resize Name column' })
    expect(handle.closest('button')).toBeNull()
    fireEvent.click(handle)
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    expect(bodyCellTexts()).toEqual(['alice', 'Bob', 'Charlie'])
  })

  it('gives every column a handle, unless the column says no', () => {
    const { rerender } = render(<DataTable caption="People" columns={columns} rows={rows} resizable />)
    expect(screen.getAllByRole('separator')).toHaveLength(2)
    rerender(<DataTable caption="People" columns={[columns[0]!, { ...columns[1]!, resizable: false }]} rows={rows} resizable />)
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    rerender(<DataTable caption="People" columns={[columns[1]!]} rows={rows} />)
    expect(screen.queryByRole('separator')).toBeNull()
  })
})

describe('pages', () => {
  it('forwards opt-in boundary controls to server pagination and omits navigation for a zero-page response', () => {
    const onPageChange = vi.fn()
    function table(pageCount: number) {
      return (
        <DataTable
          caption="People"
          columns={columns}
          rows={pageCount === 0 ? [] : rows}
          pagination={{ pageCount, onPageChange, showBoundaryControls: true }}
        />
      )
    }
    const { rerender } = render(table(4))
    fireEvent.click(screen.getByRole('button', { name: 'Last page' }))
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(4)
    rerender(table(0))
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('slices client pages, navigates, and search resets to page 1 (edge: page count from filtered rows)', () => {
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        search
        pageSize={2}
      />,
    )
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice'])
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(bodyCellTexts()).toEqual(['Bob'])

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'b' } })
    expect(bodyCellTexts()).toEqual(['Bob'])
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('clamps the rendered page when a CONTROLLED query change shrinks the result set (edge: no false empty state)', () => {
    const { rerender } = render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        search={{ query: '' }}
        pageSize={2}
        pagination={{ defaultPage: 2 }}
      />,
    )
    expect(bodyCellTexts()).toEqual(['Bob'])

    rerender(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        search={{ query: 'alice' }}
        pageSize={2}
        pagination={{ defaultPage: 2 }}
      />,
    )
    expect(bodyCellTexts()).toEqual(['alice'])
  })

  it('applies column.width via colgroup and as the resize handle starting value (edge: no width state yet)', () => {
    const widthColumns: Array<DataTableColumn<Row>> = [
      { id: 'name', header: 'Name', resizable: true, width: 200 },
      { id: 'amount', header: 'Amount' },
    ]
    render(
      <DataTable caption="People" columns={widthColumns} rows={rows} resizable />,
    )
    expect(screen.getByRole('separator', { name: 'Resize Name column' }).getAttribute('aria-valuenow')).toBe('200')
    const col = screen.getByRole('table').querySelector('colgroup col')
    expect((col as HTMLElement).style.width).toBe('200px')
  })

  it('manual mode renders rows as given, uses supplied pageCount, and emits onPageChange (server/cursor pagination)', () => {
    const onPageChange = vi.fn()
    render(
      <DataTable
        caption="People"
        columns={columns}
        rows={rows}
        pagination={{ pageCount: 5, page: 2, onPageChange }}
      />,
    )
    expect(bodyCellTexts()).toEqual(['Charlie', 'alice', 'Bob'])
    expect(screen.getByText('2 / 5')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onPageChange).toHaveBeenCalledWith(3)
  })
})
