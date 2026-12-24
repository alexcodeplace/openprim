---
"@openprim/ui-primitives": minor
"@openprim/ui-editor": minor
---

Every text that a component brings along can be in your language. `Calendar`, `Pagination`, `ToastProvider`, `DashboardShell`, `PalettePicker`, `RichTextEditor` and `EditorWidget` take `texts`, like `QueryBoundary`, `DataTable` and `Combobox`, and `Breadcrumbs` takes a `label`. `Button`, `ConfirmButton` and `Form` have `failed` for an error without words of its own.

The calendar takes the names of days and months from the browser, in the language of the page (`<html lang="de">`), and starts the week as people do there. `locale` sets another language.

| Before | After |
|---|---|
| `Calendar` is in English on every page | it is in the language of `<html lang>`. `locale="en"` keeps it in English |
| the head of the calendar says "Su", "Mo" | "Sun", "Mon" |
| the row of buttons of `RichTextEditor` is named "Formatting" | "Body formatting", with the `aria-label` of the editor. Your own: `texts={{ formatting: () => 'Formatting' }}` |
| the button for a list in `EditorWidget` shows "List" | a dot, as in `RichTextEditor`. Its name is still "Bullet list" |
