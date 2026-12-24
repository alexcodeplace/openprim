# @openprim/ui-tokens

Colors, corners, shadows and type for your whole app, as CSS variables.

More on the package page: [openprim.net/packages/ui-tokens](https://openprim.net/packages/ui-tokens)

`@openprim/ui-primitives` brings this package along. Without the components:

```sh
npm install @openprim/ui-tokens tailwindcss
```

```css
@import "tailwindcss";
@import "@openprim/ui-tokens/base.css";
@import "@openprim/ui-tokens/theme.css";
```

Now classes like `bg-surface`, `text-fg-muted` and `rounded-md` follow your tokens.

## Your own colors

Set a variable on `:root`, and yours wins:

```css
:root {
  --openprim-color-accent: light-dark(#0e5a52, #7fd6c2);
  --openprim-color-accent-fg: light-dark(#ffffff, #000000);
}
```

| Colors, all starting with `--openprim-color-` | For |
|---|---|
| `bg`, `surface`, `surface-raised` | the page, a card, something above a card |
| `fg`, `fg-muted`, `fg-subtle` | text, from strong to faint |
| `border`, `border-strong` | lines, and the edge of a control |
| `accent`, `success`, `warning`, `danger`, `info` | the main color, and the four that say how something went |
| `accent-fg`, `success-fg`, `warning-fg`, `danger-fg`, `info-fg` | the text on them |

Twelve shades of each come from these by themselves, for example `--openprim-accent-10` for a button under the mouse. Set one yourself, and yours wins.

A page follows the light or dark setting of the system. `<html data-mode="light">` or `<html data-mode="dark">` decides it.

To let people choose between light and dark:

```ts
import { colorModeScript, getColorMode, setColorMode, subscribeToColorMode } from '@openprim/ui-tokens'

// In a <script> in the <head> of every page: colorModeScript. It sets what somebody chose before the page shows.
setColorMode('dark') // or 'light', or 'system'. The browser remembers it, and other tabs follow
const stop = subscribeToColorMode(() => draw(getColorMode()))
```

With a Content-Security-Policy, the script needs your `nonce`. `ColorModeToggle` of `@openprim/ui-primitives` is a ready switch for it.

`base.css` also has the spacing, from `--openprim-space-1` (0.25rem) to `--openprim-space-24` (6rem), the corners, the sizes of text and the shadows.

## Several palettes

When people choose between palettes, write them in TypeScript and turn them into CSS:

```ts
import { themeToCss, validateContrast, type PaletteSet } from '@openprim/ui-tokens/theme-engine'

export function buildThemeCss(theme: PaletteSet): string {
  const report = validateContrast(theme)
  if (!report.pass) throw new Error(`${report.failures.length} color pairs are too close to read`)
  return themeToCss(theme)
}
```

The CSS applies to elements with matching `data-theme` and `data-palette` attributes, and needs `base.css` for the shades.
