# @openprim/ui-astryx

## 0.1.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.1.1

### Patch Changes

- c5ca556: The descriptions say in plain words what the packages are and whom they are for.

## 0.1.0

### Minor Changes

- a30a64d: One package to install, one place to import from, and one line of styles.
  
  `npm install @openprim/ui-primitives` brings Radix, the calendar and the list library along. Everything comes from the main path, and your bundler takes only what you use. The text editors live together in `@openprim/ui-editor`, and the Astryx components have a package of their own, `@openprim/ui-astryx`.
  
  | Before | After |
  |---|---|
  | `import { Button } from '@openprim/ui-primitives/radix'` | `import { Button } from '@openprim/ui-primitives'` |
  | `import { Button } from '@openprim/ui-primitives/Button'`, and the same for every other component | `import { Button } from '@openprim/ui-primitives'` |
  | `import { cn, surface } from '@openprim/ui-primitives/cva'` | `import { cn, surface } from '@openprim/ui-primitives'` |
  | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives/direction'` | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives'` |
  | `import { VirtualList } from '@openprim/ui-primitives/virtual'` | `import { VirtualList } from '@openprim/ui-primitives'` |
  | `import { EditorWidget, isEditorWidgetError } from '@openprim/ui-primitives/editor-widget'`, and its types | the same names from `@openprim/ui-editor` |
  | `<EditorWidget onChange={setHtml} ariaLabel="Body" ariaDescribedBy="hint" />` | `<EditorWidget onValueChange={setHtml} aria-label="Body" aria-describedby="hint" />` |
  | `<RichTextEditor onChange={setHtml} aria-label="Body" />` | `<RichTextEditor onValueChange={setHtml} aria-label="Body" />` |
  | `import { Selector } from '@openprim/ui-primitives/astryx'` | `import { Selector } from '@openprim/ui-astryx'`, after `npm install @openprim/ui-astryx` |
  | `import { installAnchorPositioningFallback } from '@openprim/ui-primitives/astryx/positioning'` | `import { installAnchorPositioningFallback } from '@openprim/ui-astryx'` |
  | `anchorPositioningSupport` and its types from `@openprim/ui-primitives/astryx/positioning` | the same names from `@openprim/ui-astryx` |
  | `labelIdOf(id)` from `/Field` | `useFieldControl()?.labelId` |
  | `FieldContext` and the type `FieldControlState` from `/Field` | `Field` gives the values and `useFieldControl()` reads them. The type is `NonNullable<ReturnType<typeof useFieldControl>>` |
  | the types `ToastTone` and `ToastVariantProps` from `/Toast` | `NonNullable<ToastOptions['tone']>` from `@openprim/ui-primitives` |
  | the type `TabsTriggerWithBadgeProps` from `/Tabs` | `ComponentProps<typeof TabsTriggerWithBadge>`, with `ComponentProps` from `react` |
  | `npm install @openprim/ui-primitives react-day-picker @radix-ui/react-select …` | `npm install @openprim/ui-primitives`. Remove the `@radix-ui/*` packages, `react-day-picker` and `@tanstack/react-virtual` unless you import them yourself |
  | `@source '…/@openprim/ui-primitives/dist/**/*.js'`, `@import '@openprim/ui-tokens/base.css'` and `@import '@openprim/ui-tokens/theme.css'` | `@import '@openprim/ui-primitives/styles.css'`, after `@import 'tailwindcss'` |
  
  In Astro, give `client:load` and the like a file of your own, for example `src/components/ColorMode.ts` with `export { ColorModeToggle as default } from '@openprim/ui-primitives'`. Straight from the package, the page loads all components with it, the calendar too.
  
  The text editors now have a border, spacing and buttons in your colors. They need `@import '@openprim/ui-editor/styles.css'` for it, also when you use the form of `@openprim/content-react`.
