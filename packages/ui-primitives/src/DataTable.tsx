import * as React from 'react'
import { Button } from './Button'
import { cn } from './cva'
import { getPageRows, SelectionCheckbox, usePageSelection, type DataTableSelectionOptions } from './data-table/selection'
import { ErrorState } from './ErrorState'
import { Input } from './Input'
import { Pagination } from './Pagination'
import { Skeleton } from './Skeleton'
import { Table } from './Table'

export type { DataTableSelectionOptions } from './data-table/selection'

export interface DataTableColumn<T> {
  id: string
  header: React.ReactNode
  cell?(row: T): React.ReactNode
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
  manual?: boolean
}

export interface DataTableSearchOptions {
  query?: string
  defaultQuery?: string
  onQueryChange?(query: string): void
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

interface DataTablePaginationBaseOptions {
  page?: number
  defaultPage?: number
  onPageChange?(page: number): void
  label?: string
  showBoundaryControls?: boolean
}

export type DataTablePaginationOptions = DataTablePaginationBaseOptions &
  (
    | { manual: true; pageCount: number; pageSize?: never }
    | { manual?: false; pageSize?: number; pageCount?: never }
  )

export type DataTableStaticCapability =
  | { readonly kind: 'sorting'; readonly options: DataTableSortingOptions }
  | { readonly kind: 'search'; readonly options: DataTableSearchOptions }
  | { readonly kind: 'resizing'; readonly options: DataTableColumnResizingOptions }
  | { readonly kind: 'pagination'; readonly options: DataTablePaginationOptions }

export interface DataTableSelectionCapability<T> {
  readonly kind: 'selection'
  readonly options: DataTableSelectionOptions<T>
}

export type DataTableCapability<T = unknown> = DataTableStaticCapability | DataTableSelectionCapability<T>

export function withSorting(options: DataTableSortingOptions = {}): DataTableStaticCapability {
  return { kind: 'sorting', options }
}

export function withSearch(options: DataTableSearchOptions = {}): DataTableStaticCapability {
  return { kind: 'search', options }
}

export function withColumnResizing(options: DataTableColumnResizingOptions = {}): DataTableStaticCapability {
  return { kind: 'resizing', options }
}

export function withPagination(options: DataTablePaginationOptions): DataTableStaticCapability {
  return { kind: 'pagination', options }
}

export function withSelection<T>(options: DataTableSelectionOptions<T>): DataTableSelectionCapability<T> {
  return { kind: 'selection', options }
}

export interface DataTableProps<T> {
  caption: string
  columns: Array<DataTableColumn<T>>
  rows: readonly T[]
  getRowId(row: T): string
  capabilities?: readonly DataTableCapability<T>[]
  loading?: boolean
  error?: string | null
  onRetry?(): void
  emptyState?: React.ReactNode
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

interface DataTableOptions<T> {
  sorting?: DataTableSortingOptions
  search?: DataTableSearchOptions
  resizing?: DataTableColumnResizingOptions
  pagination?: DataTablePaginationOptions
  selection?: DataTableSelectionOptions<T>
}

function resolveCapabilities<T>(capabilities: readonly DataTableCapability<T>[] = []): DataTableOptions<T> {
  const options: DataTableOptions<T> = {}
  for (const capability of capabilities) {
    if (!capability?.options) continue
    switch (capability.kind) {
      case 'sorting':
        options.sorting = capability.options
        break
      case 'search':
        options.search = capability.options
        break
      case 'resizing':
        options.resizing = capability.options
        break
      case 'pagination':
        options.pagination = capability.options
        break
      case 'selection':
        options.selection = capability.options
        break
    }
  }
  return options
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
  return typeof value === 'number' ? value : String(value)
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
  columnLabel: string
  width: number
  minWidth: number
  onResize(width: number): void
}

function inlineEndSign(element: HTMLElement): number {
  const direction = element.ownerDocument.defaultView?.getComputedStyle(element).direction
  return direction === 'rtl' ? -1 : 1
}

function ResizeHandle({ columnLabel, width, minWidth, onResize }: ResizeHandleProps) {
  const dragOrigin = React.useRef<{ pointerX: number; startWidth: number; inlineSign: number } | null>(null)

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${columnLabel} column`}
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
  rows,
  getRowId,
  capabilities,
  loading = false,
  error = null,
  onRetry,
  emptyState = 'No results.',
  className,
}: DataTableProps<T>) {
  const searchId = React.useId()
  const { sorting, search, resizing, pagination, selection } = resolveCapabilities(capabilities)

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
  }, [rows, columns, query, search])

  const sorted = React.useMemo(() => {
    if (!sorting || sorting.manual || !sort) return filtered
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
  }, [filtered, columns, sort, sorting])

  const clientPaginated = pagination !== undefined && !pagination.manual && pagination.pageSize !== undefined
  const pageCount = pagination?.manual
    ? pagination.pageCount
    : clientPaginated && pagination?.pageSize !== undefined
      ? Math.max(1, Math.ceil(sorted.length / pagination.pageSize))
      : 1
  const effectivePage = clientPaginated ? Math.min(page, pageCount) : page
  const paginated = React.useMemo(() => {
    if (!clientPaginated || pagination?.pageSize === undefined) return sorted
    return sorted.slice((effectivePage - 1) * pagination.pageSize, effectivePage * pagination.pageSize)
  }, [sorted, effectivePage, clientPaginated, pagination?.pageSize])

  const showPagination = pagination?.showBoundaryControls ? pageCount > 0 : pagination?.manual || pageCount > 1
  const resultsReady = !loading && !error
  const pageRows = React.useMemo(
    () => resultsReady ? getPageRows(rows, paginated, getRowId, selection) : [],
    [resultsReady, rows, paginated, getRowId, selection],
  )
  const enabledIds = React.useMemo(() => new Set(pageRows.filter((item) => !item.disabled).map((item) => item.id)), [pageRows])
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

  const anyWidth =
    resizing !== undefined && columns.some((column) => widths[column.id] !== undefined || column.width !== undefined)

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
        disabled={search.manual && loading}
        onChange={(event) => updateQuery(event.currentTarget.value)}
      />
    </div>
  ) : null

  let searchAnnouncement = `${serverResultCount ?? sorted.length} results`
  if (error) searchAnnouncement = announceAsyncSearch ? error : ''
  else if (loading) searchAnnouncement = announceAsyncSearch ? 'Loading results…' : ''

  return (
    <div className={cn('flex min-w-0 flex-col gap-3', className)} aria-busy={(loading && !announceAsyncSearch) || undefined}>
      {submitSearch ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!loading) submitSearch(query)
          }}
        >
          {searchField}
          <Button type="submit" tone="surface" size="sm" disabled={loading}>
            {search?.submitLabel ?? 'Search'}
          </Button>
        </form>
      ) : searchField}

      {search ? (
        <p role="status" aria-live="polite" className="sr-only">
          {searchAnnouncement}
        </p>
      ) : null}

      {error ? (
        <ErrorState
          variant="inline"
          title="Data couldn't load"
          message={error}
          action={
            onRetry ? (
              <Button tone="surface" size="sm" type="button" onClick={onRetry}>
                Try again
              </Button>
            ) : undefined
          }
        />
      ) : loading ? (
        <div className="flex flex-col gap-2" aria-busy={announceAsyncSearch || undefined}>
          <Skeleton variant="block" />
          <Skeleton variant="block" />
        </div>
      ) : paginated.length === 0 ? (
        <div className="text-sm text-fg-muted">{emptyState}</div>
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
                  const sortEnabled = sorting !== undefined && column.sortable === true
                  const isSorted = sort?.columnId === column.id
                  const resizeEnabled = resizing !== undefined && column.resizable === true
                  const width = widths[column.id] ?? column.width ?? 0
                  return (
                    <Table.Th
                      key={column.id}
                      scope="col"
                      className={resizeEnabled ? 'relative' : undefined}
                      sort={sortEnabled ? (isSorted && sort ? sort.direction : 'none') : undefined}
                      onSort={sortEnabled ? () => cycleSort(column.id) : undefined}
                    >
                      {column.header}
                      {resizeEnabled ? (
                        <ResizeHandle
                          columnLabel={columnLabel(column)}
                          width={width || (column.minWidth ?? MIN_WIDTH_DEFAULT)}
                          minWidth={column.minWidth ?? MIN_WIDTH_DEFAULT}
                          onResize={(next) => setWidths({ ...widths, [column.id]: next })}
                        />
                      ) : null}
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
                        label={selection.getRowLabel(row)}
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

      {!error && !loading && showPagination ? (
        <Pagination
          page={effectivePage}
          pageCount={pageCount}
          onPageChange={setPage}
          showBoundaryControls={pagination?.showBoundaryControls}
          label={pagination?.label ?? `${caption} pagination`}
        />
      ) : null}
    </div>
  )
}
