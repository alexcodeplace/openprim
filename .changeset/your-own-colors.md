---
"@openprim/ui-primitives": minor
"@openprim/ui-tokens": minor
---

One line of styles, and one line for your own colors:

```css
@import 'tailwindcss';
@import '@openprim/ui-primitives/styles.css';

:root { --openprim-color-accent: #b5461f; }
```

The buttons, lists and tabs make their shades from your colors, and the text on them stays readable. The page follows the light or dark setting of the system. A `className` on a `Button` or a `DialogContent` wins over its own looks.

| Before | After |
|---|---|
| `base.css` alone is dark | it is light or dark, like the system. To stay dark: `<html data-mode="dark">` |
| `themeToCss` writes the shades, for example `--openprim-accent-10` | `base.css` makes them from your colors, so it has to be on the page. The CSS of `themeToCss` has the colors, corners and sizes of text |
| your own `color-mix` for the shades, and your own spacing | you can remove them. If you keep them, yours win |
| `<Button size="base">`, `surface({ size: 'base' })` | `size="md"`, or nothing |
| `<Button radius="sm">` | gone. Corners come from `--openprim-radius-md`, or from a class: `className="rounded-sm"` |
| `<Button asChild>` or `<DialogContent asChild>` only to add a class | `<Button className="w-full">`, `<DialogContent className="p-8">` |
| a class on `DialogTitle` and `DialogDescription` for their looks | they have a size and a color. Yours win |

**What you may have to look at**

- Set your variables on `:root`. They win over ours in any order, because ours have no weight.
- The shades of the default colors are a little calmer in dark mode. With a `success`, `warning`, `danger` or `info` of your own, a button and a badge now take that color.
- `styles.css` gives `body` your background, text color and font. It is in a cascade layer, so your own CSS wins.
- The components write their looks with `ui:`, a variant that `styles.css` brings. Without that file they have no looks.
