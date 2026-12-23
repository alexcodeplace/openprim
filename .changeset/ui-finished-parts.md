---
"@openprim/ui-primitives": minor
"@openprim/ui-tokens": minor
---

Buttons, containers, dialogs and calendars look finished without styles of your own.

- `Button` has space at its sides. How much depends on its `size`.
- `Container` has the maximum width of its `size`. Without a `size` that is 56rem (`4xl`).
- The page behind a dialog gets darker, in dark mode too. `--openprim-opacity-overlay` says how much.
- The days of a `Calendar` stay easy to read under the mouse and when they are chosen.
- `Tabs` work as a filter, too: a `TabsTrigger` without a `TabsContent` doesn't point to a panel for screen readers.

**What you may have to look at**

- Buttons are wider. You can remove side padding of your own. A class on the child of `<Button asChild>` wins over ours.
- A page in a `Container` can be narrower than before. Pass another `size`, or `style={{ maxInlineSize: 'none' }}` for the whole width.
