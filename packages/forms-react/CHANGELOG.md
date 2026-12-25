# @openprim/forms-react

## 0.2.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/forms@0.5.5
  - @openprim/ui-primitives@0.4.3
  - @openprim/util@0.8.2

## 0.2.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/forms@0.5.3
  - @openprim/ui-primitives@0.4.2

## 0.2.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/forms@0.5.2
  - @openprim/ui-primitives@0.4.1

## 0.2.0

### Minor Changes

- d306041: Reading and deleting the messages of a form asks who does it, with the rights `forms.read` and `forms.delete`. Update `@openprim/forms` and `@openprim/db` together.
  
  | Before | After |
  |---|---|
  | `createDbSubmissionStore(db).list(formId, options)` | `listSubmissions(db, actor, formId, options)` from `@openprim/forms/store` |
  | `createDbSubmissionStore(db).get(formId, id)` | `getSubmission(db, actor, formId, id)` |
  | `createDbSubmissionStore(db).delete(formId, id)` | `deleteSubmission(db, actor, formId, id, { onChange })` |
  | a `SubmissionStore` of your own has `record`, `get`, `list` and `delete` | it only has `record` |
  | `nextCursor` is `undefined` at the end of a list | it is `null`, also in what your `SubmissionClient.list` gives to `@openprim/forms-react` |
  | a date as the `cursor` | the `nextCursor` of the page before |
  | `verifyRenderToken` from `@openprim/forms/antispam` | gone. `checkAntiSpam`, `recordSubmission` and `receiveForm` check the token |
  | `SubmissionClient.get` in `@openprim/forms-react` | gone, no part ever called it |
  
  `actor` is `{ userId, capabilities }`, which `auth.require` gives you.
- 90a0725: Forms come with their route and their client:
  
  - `handleForms(request, { db, origin, actor, forms, secret, visitorLimit, thanks })` from `@openprim/forms/http` takes in the forms of visitors, and lists and deletes messages for those who have the rights `forms.read` and `forms.delete`. `onMessage` hears of every message that is saved.
  - `httpForms('/api/forms')` from `@openprim/forms-react` is the `client` for `SubmissionsTable`, and its `submit` is for `FormRenderer`. A client of your own works as before.
- eff1e15: A form works before JavaScript is there, and without it. `FormRenderer` uses the controls of the browser, sends the form to `action` when there is no script, and shows what `readBack` brings back. `handleForms` takes such a form at the same address and goes to `thanks`, or back to the form.
  
  A message that is sent twice is saved once, and the answer of a captcha arrives with the form. Errors keep their `code`, `status` and `fields`, and show at their field. What `readBack` gives names its `form`, so `FormRenderer` shows it only there when a page has several.
  
  | Before | After |
  |---|---|
  | `<FormRenderer renderToken={token} />` | `<FormRenderer token={token} />`, with everything that `formToken(form, secret)` gave |
  | `submit(formId, data, renderToken)`, also in a `SubmitFn` of your own and in `useFormSubmit` | `submit(formId, data)`. The token is in `data` as `_renderToken` and `_key` |
  | `receiveForm(request, { …, challengeToken })` | `antispam: { challenge, challengeField: 'cf-turnstile-response' }` in the form. `receiveForm` finds the answer itself |
  | `FormsClientError`, `isFormsClientError` from `@openprim/forms-react` | gone. `error` is what your client threw: from `httpForms` an `HttpError` of `@openprim/util/calls/browser` |
  | `useSubmissions(client, formId, { cursor })` | `initialData`, the first page that your server has loaded |
  | `remove` of `useSubmissions` takes the message away at once, and brings it back when that fails | it goes when the server has deleted it |
  | a choice in `FormRenderer` opens with `getByRole('combobox')` and `getByRole('option')` in a test | it is a `<select>` of the browser: `selectOptions` |

### Patch Changes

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
- dd18b5e: An error of `useSignIn`, `useSignOut`, `useSignUp`, `usePasswordReset`, `useFormSubmit` and `useSubmissions` shows up once: in `error` when your screen uses it, and otherwise at the `Button` or `Form` that waits for the call, or in the browser's own report. Give `useSubmissions` a client that is made once, outside your components.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [c8d2142]
- Updated dependencies [8695031]
- Updated dependencies [4dd6837]
- Updated dependencies [a7b0cd5]
- Updated dependencies [d306041]
- Updated dependencies [90a0725]
- Updated dependencies [eff1e15]
- Updated dependencies [ff03075]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [a30a64d]
- Updated dependencies [35e76e5]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [c8d2142]
- Updated dependencies [c8d2142]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
- Updated dependencies [48154ff]
- Updated dependencies [77662a5]
  - @openprim/util@0.6.0
  - @openprim/ui-primitives@0.4.0
  - @openprim/forms@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [5fb6bbf]
- Updated dependencies [adc7355]
- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/forms@0.4.0
  - @openprim/ui-primitives@0.3.0

## 0.1.5

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/forms@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-primitives@0.2.3

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/forms@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/forms@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [8983b84]
- Updated dependencies [a92289a]
  - @openprim/ui-primitives@0.2.0
  - @openprim/forms@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.5

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.1.3

#### Patch Changes

- Updated dependencies [ee63372]
- Updated dependencies [5824112]
  - `forms` (0.3.0)
  - `ui-primitives` (0.6.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [73e9fb9]
  - `ui-primitives` (0.5.0)
  - `forms` (0.2.3)

### 0.1.1

#### Patch Changes

- Updated dependencies [6f031c3]
  - `ui-primitives` (0.4.0)

### 0.1.0

#### Minor Changes

- a1be97c: `SubmissionsTable` gains an optional `formatDate?: (iso: string) => string` prop so the host owns date presentation (locale, ordering). Defaults to the runtime locale via `toLocaleString` — never a raw ISO string. A CMS bound to a day-month-year convention passes its own `Intl.DateTimeFormat`.

#### Patch Changes

- Updated dependencies [30fd8b2]
- Updated dependencies [267d3fb]
- Updated dependencies [4ad3505]
  - `ui-primitives` (0.3.0)
  - `forms` (0.2.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [c470a10]
  - `ui-primitives` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [ed93ce1]
- Updated dependencies [d323ab5]
- Updated dependencies [9bc0255]
- Updated dependencies [5b7cc44]
  - `forms` (0.1.0)
  - `ui-primitives` (0.1.0)
