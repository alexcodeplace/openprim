# @openprim/realtime

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.1.2

### Patch Changes

- The check of the internal secret fails when the configured secret is missing or empty.

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.0

#### Minor Changes

- fd62ea1: Add the framework-neutral shared realtime browser client, make the React package a binding over that client, and add typed config, structured logger, transport-neutral error reporter, and atomic-store idempotency utility capabilities.

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- 54ab9a4: Align realtime send types with the DOM WebSocket contract under TypeScript 6 by excluding SharedArrayBuffer-backed payloads that browsers do not accept.

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
