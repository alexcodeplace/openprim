import * as React from 'react'
import { Button } from './Button'
import { cn } from './cva'
import { getPageRows, SelectionCheckbox, usePageSelection, type DataTableSelectionOptions } from './data-table/selection'
import { errorText } from './error-text'
import { ErrorState } from './ErrorState'
import { Input } from './Input'
import { Pagination, type PaginationTexts } from './Pagination'
import { MoreButton, readQuery, textsFor, useKeepFocus, useMounted, type AnyQuery, type ListLike, type QueryTexts } from './query'
import { Skeleton } from './Skeleton'
import { Table } from './Table'

export type { DataTableSelectionOptions } from './data-table/selection'

export interface DataTableColumn<T> {
  id: string
  header: React.ReactNode
  /** What stands in the cell. Without it, the property of the row with the name of the column. */
  cell?(row: T): React.ReactNode
  /** Says it for this column alone. */
  sortable?: boolean
  sortValue?(row: T): string | number | null
  searchValue?(row: T): string
  resizable?: boolean
  width?: number
  minWidth?: number
}

export interface DataTableSort {
  columnId: string
  direction: 'asc' | 'desc'
}

export interface DataTableSortingOptions {
  sort?: DataTableSort | null
  defaultSort?: DataTableSort | null
  onSortChange?(sort: DataTableSort | null): void
  /** The rows come sorted from your server. */
  manual?: boolean
}

export interface DataTableSearchOptions {
  query?: string
  defaultQuery?: string
  onQueryChange?(query: string): void
  /** Your server searches. */
  manual?: boolean
  label?: string
  /** In manual mode, updates the request when the draft is submitted. */
  onSubmit?(query: string): void
  submitLabel?: string
  /** Total server results to announce in manual mode, across all pages. */
  resultCount?: number
}

export interface DataTableColumnResizingOptions {
  widths?: Record<string, number>
  defaultWidths?: Record<string, number>
  onWidthsChange?(widths: Record<string, number>): void
}

export interface DataTablePaginationOptions {
  page?: number
  defaultPage?: number
  onPageChange?(page: number): void
  /** How many pages your server has. Then `rows` is one page. */
  pageCount?: number
  label?: string
  /** Your own words for the buttons, for example in another language. */
  texts?: Partial<PaginationTexts>
  showBoundaryControls?: boolean
}

export interface DataTableTexts extends QueryTexts {
  /** For screen readers, how many rows a search has found. */
  results(count: number): string
  /** For screen readers, while your server searches. */
  searching: string
  /** The name of the handle that makes a column wider. */
  resize(column: string): string
}

const TEXTS: Pick<DataTableTexts, 'results' | 'searching' | 'resize' | 'empty'> = {
  results: (count) => `${count} results`,
  searching: 'Loading results…',
  resize: (column) => `Resize ${column} column`,
  empty: 'No results.',
}

export interface DataTableProps<T> {
  /** What the table shows. It stands above it, and a screen reader says it. */
  caption: string
  /** The rows say what a row is, so `cell` knows its properties. */
  columns: readonly DataTableColumn<NoInfer<T>>[]
  rows?: readonly T[]
  /** Instead of `rows`: what a list hook, `useLoad` or `useQuery` gives back. The table then shows waiting, errors and the next page. */
  query?: AnyQuery<readonly T[]>
  /** The property that is different in every row, or a function that gives it. `id` unless you say otherwise. */
  rowId?: (keyof T & string) | ((row: T) => string)
  /** People sort by a click on the head of a column. */
  sortable?: boolean | DataTableSortingOptions
  /** A field for a search in all columns. A text is its label. */
  search?: boolean | string | DataTableSearchOptions
  /** Rows on one page. */
  pageSize?: number
  pagination?: DataTablePaginationOptions
  /** A box in front of every row. */
  selection?: DataTableSelectionOptions<T>
  /** People change the width of the columns. */
  resizable?: boolean | DataTableColumnResizingOptions
  emptyState?: React.ReactNode
  /** Your own words, for example in another language. */
  texts?: Partial<DataTableTexts>
  className?: string
}

const MIN_WIDTH_DEFAULT = 48
const KEYBOARD_RESIZE_STEP = 16

function useControllableState<S>(
  controlled: S | undefined,
  defaultValue: S,
  onChange?: (next: S) => void,
): [S, (next: S) => void] {
  const [internal, setInternal] = React.useState<S>(defaultValue)
  const value = controlled !== undefined ? controlled : internal
  const set = React.useCallback(
    (next: S) => {
      if (controlled === undefined) setInternal(next)
      onChange?.(next)
    },
    [controlled, onChange],
  )
  return [value, set]
}

const NO_ROWS: readonly never[] = []

/** `true` for the usual options. */
function optionsOf<O extends object>(given: boolean | O | undefined): O | undefined {
  if (!given) return undefined
  return given === true ? ({} as O) : given
}

function accessorValue<T>(row: T, column: DataTableColumn<T>): unknown {
  return (row as Record<string, unknown>)[column.id]
}

function defaultCell<T>(row: T, column: DataTableColumn<T>): React.ReactNode {
  const value = accessorValue(row, column)
  return value === null || value === undefined ? '' : String(value)
}

function sortKey<T>(row: T, column: DataTableColumn<T>): string | number | null {
  if (column.sortValue) return column.sortValue(row)
  const value = accessorValue(row, column)
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'bigint') return Number(value)
  return value instanceof Date ? value.getTime() : String(value)
}

function searchKey<T>(row: T, column: DataTableColumn<T>): string {
  if (column.searchValue) return column.searchValue(row)
  const value = accessorValue(row, column)
  return value === null || value === undefined ? '' : String(value)
}

function compareKeys(a: string | number | null, b: string | number | null): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b))
}

interface ResizeHandleProps {
  label: string
  width: number
  minWidth: number
  onResize(width: number): void
}

function inlineEndSign(element: HTMLElement): number {
  const direction = element.ownerDocument.defaultView?.getComputedStyle(element).direction
  return direction === 'rtl' ? -1 : 1
}

function ResizeHandle({ label, width, minWidth, onResize }: ResizeHandleProps) {
  const dragOrigin = React.useRef<{ pointerX: number; startWidth: number; inlineSign: number } | null>(null)

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={minWidth}
      tabIndex={0}
      className="absolute inset-y-0 end-0 w-2 cursor-col-resize touch-none select-none focus-visible:outline focus-visible:outline-accent"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const step = event.key === 'ArrowRight' ? KEYBOARD_RESIZE_STEP : -KEYBOARD_RESIZE_STEP
          const next = width + step * inlineEndSign(event.currentTarget)
          onResize(Math.max(minWidth, next))
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        dragOrigin.current = {
          pointerX: event.clientX,
          startWidth: width,
          inlineSign: inlineEndSign(event.currentTarget),
        }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!dragOrigin.current) return
        const { startWidth, pointerX, inlineSign } = dragOrigin.current
        const next = startWidth + (event.clientX - pointerX) * inlineSign
        onResize(Math.max(minWidth, next))
      }}
      onPointerUp={(event) => {
        dragOrigin.current = null
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
    />
  )
}

export function DataTable<T>({
  caption,
  columns,
  rows: givenRows,
  query: givenQuery,
  rowId = 'id' as keyof T & string,
  sortable,
  search: givenSearch,
  pageSize,
  pagination,
  selection,
  resizable,
  emptyState,
  texts: ownTexts,
  className,
}: DataTableProps<T>) {
  const searchId = React.useId()
  const sorting = optionsOf(sortable)
  const resizing = optionsOf(resizable)
  const search = optionsOf<DataTableSearchOptions>(typeof givenSearch === 'string' ? { label: givenSearch } : givenSearch)

  const texts: DataTableTexts = { ...textsFor(caption), ...TEXTS, ...ownTexts }
  const source: AnyQuery<readonly T[]> = givenQuery ?? ({ items: givenRows ?? NO_ROWS, loading: false, error: null } satisfies ListLike<readonly T[]>)
  const { status, data, busy, error, retry } = readQuery(source, useMounted())
  const rows = data ?? NO_ROWS
  const { region, keeping } = useKeepFocus(busy || ('loadingMore' in source && source.loadingMore === true))
  const getRowId = (row: T): string => {
    const id = typeof rowId === 'function' ? rowId(row) : row[rowId]
    if (id === undefined || id === null) throw new Error(`DataTable "${caption}": a row has no "${String(rowId)}". Pass rowId.`)
    return String(id)
  }

  const [sort, setSort] = useControllableState<DataTableSort | null>(
    sorting?.sort,
    sorting?.defaultSort ?? null,
    sorting?.onSortChange,
  )
  const [query, setQuery] = useControllableState<string>(
    search?.query,
    search?.defaultQuery ?? '',
    search?.onQueryChange,
  )
  const [page, setPage] = useControllableState<number>(
    pagination?.page,
    pagination?.defaultPage ?? 1,
    pagination?.onPageChange,
  )
  const [widths, setWidths] = useControllableState<Record<string, number>>(
    resizing?.widths,
    resizing?.defaultWidths ?? {},
    resizing?.onWidthsChange,
  )

  const filtered = React.useMemo(() => {
    if (!search || search.manual || query.trim() === '') return rows
    const needle = query.trim().toLowerCase()
    return rows.filter((row) => columns.some((column) => searchKey(row, column).toLowerCase().includes(needle)))
  }, [rows, columns, query, search === undefined, search?.manual])

  const sorted = React.useMemo(() => {
    if (sorting?.manual || !sort) return filtered
    const column = columns.find((c) => c.id === sort.columnId)
    if (!column) return filtered
    const direction = sort.direction === 'asc' ? 1 : -1
    return filtered
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const keyA = sortKey(a.row, column)
        const keyB = sortKey(b.row, column)
        if (keyA === null || keyB === null) {
          if (keyA === null && keyB === null) return a.index - b.index
          return keyA === null ? 1 : -1
        }
        const order = compareKeys(keyA, keyB)
        return order !== 0 ? order * direction : a.index - b.index
      })
      .map((entry) => entry.row)
  }, [filtered, columns, sort, sorting?.manual])

  const serverPages = pagination?.pageCount
  const clientPaginated = serverPages === undefined && pageSize !== undefined
  const pageCount = serverPages ?? (pageSize === undefined ? 1 : Math.max(1, Math.ceil(sorted.length / pageSize)))
  const effectivePage = clientPaginated ? Math.min(page, pageCount) : page
  const paginated = React.useMemo(() => {
    if (!clientPaginated || pageSize === undefined) return sorted
    return sorted.slice((effectivePage - 1) * pageSize, effectivePage * pageSize)
  }, [sorted, effectivePage, clientPaginated, pageSize])

  const showPagination = pagination?.showBoundaryControls ? pageCount > 0 : serverPages !== undefined || pageCount > 1
  const resultsReady = !busy && !error
  const pageRows = getPageRows(rows, paginated, getRowId, selection)
  const enabledIds = new Set(pageRows.filter((item) => !item.disabled).map((item) => item.id))
  const { selectedIds, setSelection, setRowSelected } = usePageSelection(selection, enabledIds, resultsReady)
  const headerChecked = selectedIds.size === 0 ? false : selectedIds.size === enabledIds.size ? true : 'mixed'
  const submitSearch = search?.manual ? search.onSubmit : undefined
  const serverResultCount = search?.manual ? search.resultCount : undefined
  const announceAsyncSearch = submitSearch !== undefined || serverResultCount !== undefined

  function resetToFirstPage() {
    if (clientPaginated) setPage(1)
  }

  function cycleSort(columnId: string) {
    if (!sort || sort.columnId !== columnId) {
      setSort({ columnId, direction: 'asc' })
    } else {
      setSort(sort.direction === 'asc' ? { columnId, direction: 'desc' } : null)
    }
    resetToFirstPage()
  }

  function updateQuery(next: string) {
    setQuery(next)
    resetToFirstPage()
  }

  /** A column with only buttons in it has nothing to sort by. */
  const canSort = (column: DataTableColumn<T>) =>
    column.sortable ?? (sorting !== undefined && (column.sortValue !== undefined || rows.some((row) => accessorValue(row, column) !== undefined)))
  const canResize = (column: DataTableColumn<T>) => column.resizable ?? resizing !== undefined
  const anyWidth =
    columns.some(canResize) && columns.some((column) => widths[column.id] !== undefined || column.width !== undefined)

  function columnLabel(column: DataTableColumn<T>): string {
    return typeof column.header === 'string' ? column.header : column.id
  }

  const searchField = search ? (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={searchId} className="text-sm font-semibold text-fg">
        {search.label ?? 'Search'}
      </label>
      <Input
        id={searchId}
        type="search"
        size="sm"
        value={query}
        disabled={search.manual && busy}
        onValueChange={updateQuery}
      />
    </div>
  ) : null

  let searchAnnouncement = texts.results(serverResultCount ?? sorted.length)
  if (error) searchAnnouncement = announceAsyncSearch ? errorText(error, texts.failed) : ''
  else if (busy) searchAnnouncement = announceAsyncSearch ? texts.searching : ''

  return (
    <div ref={region} tabIndex={-1} className={cn('flex min-w-0 flex-col gap-3 outline-none', className)} aria-busy={(busy && !announceAsyncSearch) || undefined}>
      {submitSearch ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) submitSearch(query)
          }}
        >
          {searchField}
          <Button type="submit" tone="surface" size="sm" disabled={busy}>
            {search?.submitLabel ?? 'Search'}
          </Button>
        </form>
      ) : searchField}

      {search ? (
        <p role="status" aria-live="polite" className="sr-only">
          {searchAnnouncement}
        </p>
      ) : null}

      {status === 'failed' ? (
        <div role="alert">
          <ErrorState
            variant="inline"
            title={texts.failed}
            message={errorText(error, '')}
            action={
              <Button size="sm" onClick={keeping(retry)}>
                {texts.retry}
              </Button>
            }
          />
        </div>
      ) : status === 'waiting' ? (
        <div className="flex flex-col gap-2" aria-busy={announceAsyncSearch || undefined}>
          <Skeleton variant="block" />
          <Skeleton variant="block" />
        </div>
      ) : paginated.length === 0 ? (
        <div className="text-sm text-fg-muted">{emptyState ?? texts.empty}</div>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <Table caption={caption} className={anyWidth ? 'table-fixed' : undefined}>
            {anyWidth ? (
              <colgroup>
                {selection ? <col className="w-[var(--openprim-touch-min)]" /> : null}
                {columns.map((column) => {
                  const width = widths[column.id] ?? column.width
                  return <col key={column.id} style={width !== undefined ? { width: `${width}px` } : undefined} />
                })}
              </colgroup>
            ) : null}
            <Table.Head>
              <Table.Row>
                {selection ? (
                  <Table.Th scope="col">
                    <SelectionCheckbox
                      label={selection.selectAllLabel ?? 'Select all rows on this page'}
                      checked={headerChecked}
                      disabled={enabledIds.size === 0}
                      onCheckedChange={(checked) => setSelection(checked ? new Set(enabledIds) : new Set())}
                    />
                  </Table.Th>
                ) : null}
                {columns.map((column) => {
                  const sortEnabled = canSort(column)
                  const isSorted = sort?.columnId === column.id
                  const resizeEnabled = canResize(column)
                  const width = widths[column.id] ?? column.width ?? 0
                  return (
                    <Table.Th
                      key={column.id}
                      scope="col"
                      className={resizeEnabled ? 'relative' : undefined}
                      sort={sortEnabled ? (isSorted && sort ? sort.direction : 'none') : undefined}
                      onSort={sortEnabled ? () => cycleSort(column.id) : undefined}
                      beside={resizeEnabled ? (
                        <ResizeHandle
                          label={texts.resize(columnLabel(column))}
                          width={width || (column.minWidth ?? MIN_WIDTH_DEFAULT)}
                          minWidth={column.minWidth ?? MIN_WIDTH_DEFAULT}
                          onResize={(next) => setWidths({ ...widths, [column.id]: next })}
                        />
                      ) : undefined}
                    >
                      {column.header}
                    </Table.Th>
                  )
                })}
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {pageRows.map(({ row, id, disabled }) => (
                <Table.Row key={id}>
                  {selection ? (
                    <Table.Td>
                      <SelectionCheckbox
                        label={selection.getRowLabel?.(row) ?? `Select ${columns[0] ? searchKey(row, columns[0]) || id : id}`}
                        checked={selectedIds.has(id)}
                        disabled={disabled}
                        onCheckedChange={(checked) => setRowSelected(id, checked)}
                      />
                    </Table.Td>
                  ) : null}
                  {columns.map((column) => (
                    <Table.Td key={column.id}>{column.cell ? column.cell(row) : defaultCell(row, column)}</Table.Td>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}

      {error && status !== 'failed' && status !== 'waiting' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
          <span>{errorText(error, texts.failed)}</span>
          <Button size="sm" onClick={keeping(retry)}>
            {texts.retry}
          </Button>
        </div>
      ) : null}

      {status === 'ready' ? <MoreButton query={source} label={texts.more} keeping={keeping} /> : null}

      {status !== 'failed' && status !== 'waiting' && showPagination ? (
        <Pagination
          page={effectivePage}
          pageCount={pageCount}
          onPageChange={setPage}
          showBoundaryControls={pagination?.showBoundaryControls}
          label={pagination?.label ?? `${caption} pagination`}
          texts={pagination?.texts}
        />
      ) : null}
    </div>
  )
}
