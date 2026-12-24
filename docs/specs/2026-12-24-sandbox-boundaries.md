# Run code you don't trust

`@openprim/sandbox` runs JavaScript of other people, such as a plugin or a rule that a customer wrote. The code sees the language and the functions the app gives it, and nothing else. It runs on Node and on Cloudflare Workers.

## Why

Code that runs beside the app's own can read its keys, its memory and its network. `node:vm` is no boundary, and Workers have no `eval`. An engine of its own is a boundary: here QuickJS, compiled to WebAssembly. The engine is a small part of the work. The rest is stopping code that never ends, eats memory or floods the app with requests, and telling whose fault it was.

## What it promises

- The code has no network, files, environment, timers, clock of the host or `import`. Its `Date` stands still at the start of the run, in UTC. It reaches the app through `host.call` only, as text.
- Every run starts in a fresh world. Nothing of one run is there in the next.
- A run ends: after its steps, its time or its calls. Code that the engine can't interrupt is ended from outside, with the thread or object it runs in.
- One plugin can't stop another by what it calculates. Each `place` has its own engine, and its own thread or object. On Node, `maxPlaces` keeps many places from using up the memory. On Cloudflare this is weaker: objects can share an isolate, with its thread and its 128 MB. There one plugin can slow down another or end its runs, which give `lost`, and the app limits how many places run at once.
- `run` never throws.

It does not promise that an allowed call is harmless. **`host.call` runs outside the sandbox, and the app checks the rights on every call.** The request comes from the code, and so does everything in it.

## The runner

Every host has the same interface:

```ts
interface SandboxRunner {
  run(job: SandboxJob, host: SandboxHost): Promise<SandboxResult>
}
```

| `SandboxJob` | |
| --- | --- |
| `place` | Who the code belongs to. Two places never share an engine. With several tenants, the tenant is a part of it |
| `digest` | Names the code, so that it is fetched once |
| `name` | The function to call. The code exports an object of functions as its default. An empty name gives the names of all functions instead |
| `input` | Any JSON value, the first argument |
| `limits` | `steps`, `memoryBytes`, `calls` and `timeMs` |

A job that can't be run, such as one without a place, with a limit out of range or with an input that is no JSON, gives `not-started`.

| `SandboxHost` | |
| --- | --- |
| `code()` | The source, asked only when the engine doesn't have it |
| `call(method, args)` | Answers one request with a JSON value. An error of the class `SandboxCallError` reaches the code with its `code` and message. Any other error becomes `unavailable`, without its text |

`SandboxResult` has `log` (at most 50 lines of 500 characters) and `cold`, and is one of:

- `{ ok: true, value }`
- `{ ok: false, fault: 'code', reason, message }`: the code did it. `reason` is `threw`, `no-function`, `bad-answer`, `too-many-steps`, `too-slow`, `too-many-calls`, `too-much-memory`, `too-much-text`, `never-settles` or `ended-by-host`.
- `{ ok: false, fault: 'sandbox', reason, message }`: not the code. `reason` is `busy`, `lost` or `not-started`. The message is for the app's own log, because it can name files of the server.

Code that breaks the engine itself counts as `ended-by-host`.

An app can pause a plugin after some results with `fault: 'code'`, and never because of `fault: 'sandbox'`.

`listFunctions(runner, { place, digest, code })` loads the code and gives a `SandboxResult` with the names of the functions it exports, without calling one. Use another place than the running version has.

## Inside

A function gets `(input, host)`. `host.call(method, ...args)` returns a promise, and `host.log(...values)` writes to the log. An app that wants a nicer interface passes `prelude` to the engine: the source of a function that takes `host` and returns what the code gets instead. The prelude protects nothing, because the code can change it. It gets `host` only, not the input. When it fails, the run gives `not-started`.

## Limits

| | |
| --- | --- |
| `steps` | One is about ten thousand loops or calls. At least 1. A single long operation of the language counts as nothing, and only the host ends it |
| `memoryBytes` | Room reserved for the run, and the largest single piece, from 1 to 32 MB. It is **not** the most it can use: QuickJS doesn't count that here. The hard limit is 48 MB for all runs of a place |
| `calls` | Requests to the app. Those that the app still works on have at most 2 MB of text together |
| `timeMs` | Waiting for the app included. From 1 to 3,600,000. Cloudflare's clock stands still while code calculates, so there it covers only waiting |
| `maxPlaces` | An option of `threadSandbox` and `quickJsEngine`: how many places are there at once, 8 without it. An idle one makes room for a new one. When all are busy, a run waits up to 2 seconds and gives `busy` |

The input, a request, an answer and the source have at most 2 MB of text. An answer of the app that is longer reaches the code as an error with the code `too-much-text`. Runs of a place share 32 MB and wait up to 2 seconds for room. Code that goes on after it was stopped, such as an endless loop that starts async functions, is ended together with its engine, and other runs of the place give `lost`. When runs that wait hold so much memory that the next one can't start, they end with `too-much-memory` and the next one gives `lost`.

## Hosts

| Import | Where a place runs |
| --- | --- |
| `@openprim/sandbox/node` | `threadSandbox({ prelude?, worker?, maxPlaces? })`: a worker thread with an empty environment. One that is silent for 2 seconds is ended, and one that is idle for a minute too. `worker` is the address of the thread's file, for an app whose bundler moves it |
| `@openprim/sandbox/node/thread` | The thread's file, for a bundler that needs it as an entry of its own. `quickjs.wasm` from `dist/adapters` has to be beside it |
| `@openprim/sandbox/cloudflare` | `SandboxObject`, a Durable Object class to export, and `objectSandbox(namespace, { prelude? })`. Cloudflare ends an object after `limits.cpu_ms` of work, or 30 seconds without it. Only that error blames the code. An object that is silent for 4 seconds longer than `timeMs` gives `lost`, and its run can't reach the app any more |
| `@openprim/sandbox/quickjs` | `quickJsEngine({ loadModule, prelude?, maxPlaces? })`: the engine alone. Nothing outside can end it, so it is for tests and for hosts of your own |

`quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync` are optional peers, pinned to exactly 0.32.0, because the package replaces the clock and checks the memory of that build. `dist/adapters` has a copy of the engine's `.wasm` file: the tools of Cloudflare find such a file only by an import that ends with `.wasm`. `.` has the types, `SandboxCallError` and `listFunctions`, and imports neither. The object is reached only through its binding. It has no `fetch` handler.

## Not included

- Rights, installing, updating and pausing plugins.
- TypeScript, packages and several files. The source is one JavaScript module without imports.
- Protection from timing attacks between a run and its own host.
