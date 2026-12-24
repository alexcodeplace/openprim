# Coding standard

## 1. Design

Keep implementations direct. Validate trust boundaries, handle partial failures, and preserve security and accessibility. Specify behavior at the public API before changing it.

## 2. Implementation

Prefer language and platform primitives, then existing library helpers. Write a local helper when it clarifies repeated logic. Introduce a dependency or an abstraction when a concrete caller needs it. Use a bounded cache for expensive reusable objects such as locale formatters and regular expressions on hot paths.

## 4. Public API checklist

- Declare public inputs, outputs, and errors explicitly. Use stable error codes and structural guards that work across package instances.
- Validate request data at the boundary and allowlist sensitive output. Enforce resource and tenant access in the relevant query or transaction.
- Keep deployment settings, market assumptions, and application policy in the host.
- Define typed adapter interfaces for providers and runtime-specific primitives. Register or inject implementations at the integration boundary.
- Publish ESM with `types`, `import` and `default` conditions, in that order. `default` names the same file as `import`, so that tools that load through `require` find it. Use capability subpaths with accurate side-effect metadata. Keep distribution files under `dist`.
- Depend on a sibling module (`workspace:^`) only when the package can't do its main job without it. For a type, or for a feature that not every app uses, declare what you need as a type of your own and let the app pass the implementation in. Keep the sibling in `devDependencies`, with a test that the two still fit. Optional dependencies are installed by default, so they don't make a sibling optional.
- Use peers for host-supplied frameworks or provider SDKs.
- Keep package manifests, generated declarations, and the module registry current.
- Include a co-located behavioral test for each export. Cover invalid inputs, fallbacks, and retry behavior where applicable.

## 5. Moving existing code

Replace source-specific defaults with caller configuration. Keep factories that validate, derive, or initialize behavior. Reuse the bounded memoization helper in `@openprim/util/memo` with stable keys where appropriate.

### 5.1 Audited code

Preserve audited implementations and their security regression tests. Adapt application dependencies around the implementation. If the contract requires a change to an audited body, document the required change and review the behavioral diff before proceeding.

## 5A. Capability layering

Keep the common core small. Put reusable optional capabilities behind importable subpaths or compose them from sibling modules. Confirm the contract with a consumer outside the application that supplied the first implementation.

## 6. UI and framework integrations

- Use semantic elements, accessible names, and appropriate keyboard and focus behavior.
- Use container queries for components and viewport breakpoints for page layouts. Use `--breakpoint-*` design tokens for the latter. Preserve Tailwind’s shared `--container-*` scale.
- Test interactive components at narrow and wide sizes. Allow tables and other dense content to adapt or scroll.
- Keep framework integrations in sibling packages such as `@openprim/i18n-react`. Keep rendering and application layout in the host.
- Choose hydration boundaries explicitly. Keep server rendering safe and connect provider context across boundaries where needed.

## 8. Server runtime

Use web-standard request and response types in portable modules. Initialize clients when called and expose database or queue integrations through adapters. Keep routing and middleware in the application. Make webhook and queue handlers idempotent.

See the [authorization](authz.md), [financial operations](money.md), and [UI](ui-liveness-and-a11y.md) standards for additional requirements.
