# @openprim/ui-tokens

Colors, corners, shadows and type for your whole app, as CSS variables.

More on the package page: [openprim.net/packages/ui-tokens](https://openprim.net/packages/ui-tokens)

```sh
npm install @openprim/ui-tokens tailwindcss
```

```css
@import "tailwindcss";
@import "@openprim/ui-tokens/base.css";
@import "@openprim/ui-tokens/theme.css";
```

Now classes like `bg-surface`, `text-fg-muted` and `rounded-md` follow your tokens. To turn your own colors into CSS, use the theme engine:

```ts
import { themeToCss, validateContrast, type PaletteSet } from '@openprim/ui-tokens/theme-engine'

export function buildThemeCss(theme: PaletteSet): string {
  const report = validateContrast(theme)
  if (!report.pass) throw new Error(`${report.failures.length} color pairs are too close to read`)
  return themeToCss(theme)
}
```

The CSS applies to elements with matching `data-theme` and `data-palette` attributes. It follows the system's light or dark setting unless you set `data-mode`. `base.css` is dark, and your theme adds light mode. The buttons, tabs and lists of `@openprim/ui-primitives` take your accent: `themeToCss` mixes the numbered shades, like `--openprim-accent-10` for the hover, from your colors. To choose a shade yourself, set it after this CSS on `:root[data-theme="…"][data-palette="…"]`.

`base.css` also has the spacing, from `--openprim-space-1` (0.25rem) to `--openprim-space-24` (6rem).
