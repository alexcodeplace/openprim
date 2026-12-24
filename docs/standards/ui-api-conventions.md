# UI Primitive API Conventions

These conventions govern the APIs defined in `packages/ui-primitives/src`. `packages/ui-astryx` follows §5. See the [UI standard](ui-liveness-and-a11y.md) for tokens, accessibility, and rendering behavior.

**One rule:** choose the API shape first, then keep the surface narrow and consistent.

## 1. Primitive API families

Every primitive file MUST fit one family. Mixing families in one file is a smell.

| Family | Shape | When to use | Exemplar files |
|---|---|---|---|
| **Leaf primitive** | Single exported component; native or selected-engine prop surface; optional `className`; `forwardRef` when the consumer may need DOM focus/measurement | buttons, inputs, toggles, triggers | `packages/ui-primitives/src/Button.tsx`, `Input.tsx`, `Textarea.tsx`, `Checkbox.tsx`, `Switch.tsx` |
| **Compound wrapper** | Re-export upstream root pieces plus a small styled subset | engine primitives where consumers compose the tree | `Dialog.tsx`, `DropdownMenu.tsx`, `Select.tsx`, `Tabs.tsx` |
| **Opinionated composite** | Narrow typed props; semantic markup; no broad prop spreading; usually no ref | layout, status, navigation, pickers, shells | `Breadcrumbs.tsx`, `DashboardShell.tsx`, `ErrorState.tsx`, `PalettePicker.tsx` |
| **State owner** | Provider + hook or root + attached subcomponents; internal state machine is part of the API | toast system, table namespace | `Toast.tsx`, `Table.tsx` |

## 2. Rules by family

### 2.1 Leaf primitives

- MUST extend the underlying native or selected-engine prop contract unless the component is intentionally opinionated.
- MUST use `React.forwardRef` when the consumer may need focus, measurement, or imperative interop.
- SHOULD expose controlled and uncontrolled forms for user-editable state (`value` + `onChange`, or `checked` + `defaultChecked` + `onCheckedChange`).
- SHOULD accept `className` as the styling escape hatch.
- Form controls SHOULD read `Field` context when label/hint/error wiring is shared.
- `Button`-like components SHOULD set a safe default `type="button"` unless submit behavior is the goal.

### 2.2 Compound wrappers

- MUST preserve upstream naming unless there is a deliberate platform rename.
- MUST export only the styled pieces the design system actually supports.
- SHOULD mirror upstream prop types directly with `ComponentPropsWithoutRef` / `ElementRef`.
- SHOULD keep styling in wrapper components, not by forking upstream behavior.

### 2.3 Opinionated composites

- MUST declare a narrow data contract instead of pretending to be a generic DOM passthrough.
- MUST own semantic markup and accessibility for their specific job.
- MAY omit refs and broad prop spreading when the abstraction is intentionally high-level.
- SHOULD still expose `className` when layout customization is expected.

### 2.4 Stateful surfaces

- MUST make the ownership boundary explicit: either the caller owns state, or the primitive does.
- Provider-backed APIs SHOULD export both the provider and the hook.
- Attached-subcomponent namespaces are acceptable when they improve semantic composition and keep imports short.

## 3. Cross-cutting rules

- Prefer semantic HTML first. `Breadcrumbs`, `DataList`, `Pagination`, `Table`, and `DashboardShell` are the local exemplars.
- Prefer the selected engine's upstream primitive when focus management, portals, or roving selection are hard to get right by hand. Do not rebuild an engine feature merely to normalize two engines.
- Reuse shared token helpers (`surface`, `cn`, `cva`) instead of ad hoc style props.
- Use container queries for primitives that adapt inside arbitrary host layouts. Viewport breakpoints are acceptable for page-shell components only.
- Do not leak optional-peer types through the public seam. `Calendar.tsx` is the exemplar for translating a third-party type into a platform-owned type.

## 4. Primitive API consistency

- **Main inconsistency to police:** leaves split between "native-prop passthrough" (`Button`, `Input`, `Textarea`, `Checkbox`, `Switch`) and "narrow bespoke API" (`Avatar`, `Badge`, `Card`, `Skeleton`). A new primitive MUST choose deliberately between those two shapes and say which in its PR.
- **A gap without a verdict is not allowed.** Every audit finding is either FIXED, FIX-OPEN (routed to an owner), or ACCEPTED with the deciding rule cited. "Descriptive" observation of a defect is itself a defect.

## 5. Current decisions

- There is one way to import: the main path of `@openprim/ui-primitives`. Radix, the calendar and the list library are normal dependencies, and their types stay inside.
- A control says what somebody wants to do: `<Select label options value onValueChange />`. The Radix parts underneath are not exported when one component covers them. Use cases that need the parts, such as menus and dialogs with content of their own, keep them.
- `@openprim/ui-astryx` passes on Astryx under its own names. Wrap one of its parts only when a concrete problem proves the need.
- Keep opinionated composites explicit. Do not retrofit broad DOM passthrough props onto shell/status/navigation components just for symmetry.
- When adding a new platform-authored form control, match the `Input` / `Textarea` / `Checkbox` / `Switch` pattern first: native props, `forwardRef`, `Field` context, ARIA escape hatches.

## 6. Enforcement

- **seam-reviewer per-diff review** checks every platform-authored `ui-primitives` API change against §1–§3: family declared, family rules satisfied, no mixed-family file. Engine-preserving capability barrels are checked against §5 + their boundary spec instead of being forced into a wrapper family.
- **`openprim-ui-enforcement` AST rules** gate the mechanical subset (inline styles, raw literals) — they do NOT prove API conformance; the review does.
- A new primitive is **not done** until: family chosen (§1) · family rules pass (§2) · cross-cutting rules pass (§3) · the catalog audit gains its row with a verdict column.
