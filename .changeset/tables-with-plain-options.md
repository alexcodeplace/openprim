---
"@openprim/ui-primitives": minor
---

A table takes its options as plain props: `<DataTable caption="Errors" rows={errors} rowId="code" columns={columns} sortable search="Search errors" pageSize={20} />`. With `query={orders}` it takes what a list hook gives back, and shows waiting, errors and the button for the next page itself.

| Before | After |
|---|---|
| `getRowId={(row) => row.code}` | `rowId="code"`, or a function. For `id` nothing |
| `capabilities={[withSorting()]}`, and `sortable: true` on the columns | `sortable`. A column that has nothing to sort by, such as one with buttons, stays as it is. `sortable: false` leaves a column out |
| `withSorting({ manual: true, sort, onSortChange })` | `sortable={{ manual: true, sort, onSortChange }}` |
| `withSearch({ label: 'Search content' })` | `search="Search content"` |
| `withSearch({ manual: true, … })` | `search={{ manual: true, … }}` |
| `withPagination({ pageSize: 20 })` | `pageSize={20}` |
| `withPagination({ manual: true, page, pageCount, onPageChange })` | `pagination={{ page, pageCount, onPageChange }}` |
| `withSelection({ getRowLabel, … })` | `selection={{ … }}`. `getRowLabel` can be left out: it is "Select" and the text of the first column |
| `withColumnResizing()`, and `resizable: true` on the columns | `resizable`. `resizable: false` leaves a column out |
| `rows={rows} loading={loading} error={message} onRetry={reload}` | `query={{ items: rows, loading, error, reload }}`. `error` can be the `Error` itself. Old rows stay while it loads again |
| the types `DataTableCapability`, `DataTableStaticCapability` and `DataTableSelectionCapability` | gone |

An error now has the caption in its headline, for example "Orders couldn't load". `Table.Th` has `beside` for something that stands next to its button for sorting.
