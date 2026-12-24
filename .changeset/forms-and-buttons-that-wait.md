---
"@openprim/ui-primitives": minor
---

Save, wait and ask without code of your own around it.

- `<Form done="Profile saved" onSubmit={(data) => api.put('/profile', …)}>` sends once, and shows what went wrong. An error for a field stands at the field with that `name`, which gets the focus.
- `<Button done="Entry moved to the trash" onClick={() => api.post(…)}>` is busy until the promise ends, and shows a message when it has worked or failed.
- `<ConfirmButton question="Delete this entry for good?" onConfirm={…}>` asks first, and stays open with the error when it fails. When it is gone with the row that it deleted, the keyboard goes on at the next row, or where `focusAfter` says.

**What you may have to look at**

- A `Button` now waits for every `onClick` that gives back a promise, and with a `ToastProvider` it shows its error. The error of one of our hooks it leaves to you when your screen uses `error`. For an error of your own that you show yourself, give nothing back: `onClick={() => void save()}`. The README says who shows what.
- Messages that you make with `toast()` are a little wider at the end, so that the text leaves room for the button that closes them.
