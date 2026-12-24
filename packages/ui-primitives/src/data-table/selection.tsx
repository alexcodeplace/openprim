import * as React from 'react'

export interface DataTableSelectionOptions<T> {
  selectedRowIds?: ReadonlySet<string>
  defaultSelectedRowIds?: ReadonlySet<string>
  onSelectionChange?(ids: ReadonlySet<string>): void
  /** The name of the box, for screen readers. "Select" and the text of the first column unless you say otherwise. */
  getRowLabel?(row: T): string
  isRowDisabled?(row: T): boolean
  /** Changes reset uncontrolled selection. Controlled callers clear their selected IDs. */
  selectionScopeKey?: string
  selectAllLabel?: string
}

const emptySelection: ReadonlySet<string> = new Set()

export function getPageRows<T>(
  rows: readonly T[],
  visibleRows: readonly T[],
  getRowId: (row: T) => string,
  selection: DataTableSelectionOptions<T> | undefined,
) {
  if (!selection) return visibleRows.map((row) => ({ row, id: getRowId(row), disabled: false }))

  const ids = new Set<string>()
  const idsByRow = new Map<T, string>()
  for (const row of rows) {
    const id = getRowId(row)
    if (ids.has(id)) throw new Error(`Duplicate row ID: ${id}`)
    ids.add(id)
    idsByRow.set(row, id)
  }

  return visibleRows.map((row) => ({
    row,
    id: idsByRow.get(row) ?? getRowId(row),
    disabled: selection.isRowDisabled?.(row) ?? false,
  }))
}

function intersect(ids: ReadonlySet<string>, enabledIds: ReadonlySet<string>): ReadonlySet<string> {
  const result = new Set<string>()
  for (const id of ids) {
    if (enabledIds.has(id)) result.add(id)
  }
  return result.size === ids.size ? ids : result
}

function equalIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of left) if (!right.has(id)) return false
  return true
}

export function usePageSelection<T>(
  options: DataTableSelectionOptions<T> | undefined,
  enabledIds: ReadonlySet<string>,
  resultsReady: boolean,
) {
  const scope = options?.selectionScopeKey
  const [internal, setInternal] = React.useState(() => ({ scope, ids: options?.defaultSelectedRowIds ?? emptySelection }))
  const controlled = options?.selectedRowIds !== undefined
  const requestedIds = options?.selectedRowIds ?? internal.ids
  const scopeChanged = !controlled && scope !== internal.scope
  const selectedIds = scopeChanged ? emptySelection : intersect(requestedIds, enabledIds)
  const onSelectionChange = options?.onSelectionChange
  const previousCorrection = React.useRef<{
    scope: string | undefined
    requested: ReadonlySet<string>
    selected: ReadonlySet<string>
  }>(null)

  React.useEffect(() => {
    if (!options || (!resultsReady && !scopeChanged)) return
    if (!scopeChanged && selectedIds === requestedIds) {
      previousCorrection.current = null
      return
    }
    if (controlled && !onSelectionChange) return
    // A controlled caller can decline a correction and render equivalent new Sets.
    // Avoid repeating it across those renders or StrictMode effect replays.
    const previous = previousCorrection.current
    if (previous && previous.scope === scope && equalIds(previous.requested, requestedIds) && equalIds(previous.selected, selectedIds)) return
    const ids = new Set(selectedIds)
    previousCorrection.current = { scope, requested: requestedIds, selected: ids }
    if (!controlled) setInternal({ scope, ids })
    if (controlled || requestedIds.size > 0) onSelectionChange?.(ids)
  }, [options, resultsReady, scopeChanged, selectedIds, requestedIds, controlled, scope, onSelectionChange])

  function setSelection(ids: ReadonlySet<string>) {
    if (!controlled) setInternal({ scope, ids })
    onSelectionChange?.(ids)
  }

  function setRowSelected(id: string, checked: boolean) {
    const ids = new Set(selectedIds)
    if (checked) ids.add(id)
    else ids.delete(id)
    setSelection(ids)
  }

  return { selectedIds, setSelection, setRowSelected }
}

interface SelectionCheckboxProps {
  label: string
  checked: boolean | 'mixed'
  disabled?: boolean
  onCheckedChange(checked: boolean): void
}

export function SelectionCheckbox({ label, checked, disabled, onCheckedChange }: SelectionCheckboxProps) {
  const mixed = checked === 'mixed'
  return (
    <label className="inline-flex min-h-[var(--openprim-touch-min)] min-w-[var(--openprim-touch-min)] items-center justify-center has-[:disabled]:cursor-not-allowed">
      <input
        ref={(element) => {
          if (element) element.indeterminate = mixed
        }}
        type="checkbox"
        checked={checked === true}
        aria-checked={mixed ? 'mixed' : undefined}
        disabled={disabled}
        className="size-4 accent-[var(--openprim-accent-9)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]"
        onChange={(event) => {
          const next = event.currentTarget.checked
          event.currentTarget.indeterminate = mixed
          onCheckedChange(next)
        }}
      />
      <span className="sr-only">{label}</span>
    </label>
  )
}
