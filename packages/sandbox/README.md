# @openprim/sandbox

Runs JavaScript that you don't trust, such as a plugin or a rule that a customer wrote. The code sees the language and the functions you give it, and nothing else. It works on Node and on Cloudflare Workers.

More on the package page: [openprim.net/packages/sandbox](https://openprim.net/packages/sandbox)

```sh
npm install @openprim/sandbox quickjs-emscripten-core@0.32.0 @jitl/quickjs-wasmfile-release-sync@0.32.0
```

```ts
import { SandboxCallError } from '@openprim/sandbox'
import { threadSandbox } from '@openprim/sandbox/node'

const sandbox = threadSandbox() // once for the whole app

const code = `export default {
  async greet(name, host) {
    const city = await host.call('city', name)
    host.log('asked for', name)
    return 'Hello ' + name + ' from ' + city
  },
}`

const result = await sandbox.run(
  {
    place: 'shop-1 greeter', // who the code belongs to
    digest: 'greeter-1', // names the code, for example a hash of it
    name: 'greet',
    input: 'Dana',
    limits: { steps: 100, memoryBytes: 8 * 1024 * 1024, calls: 20, timeMs: 8_000 },
  },
  {
    code: async () => code,
    call: async (method, args) => {
      if (method === 'city' && args[0] === 'Dana') return 'Haifa'
      throw new SandboxCallError('not-allowed', 'You may not ask for this.')
    },
  },
)

console.log(result) // { ok: true, value: 'Hello Dana from Haifa', log: ['asked for Dana'], cold: true }
```

The code is one JavaScript module without imports. It exports an object of functions as its default. A function gets `(input, host)` and returns a JSON value.

**`call` runs outside the sandbox, so check the rights on every call.** The request comes from the code, and so does everything in it. The sandbox can't know whether an allowed call does harm.

## What the code can reach

| | |
| --- | --- |
| Your app | Only `host.call` and `host.log`, as text. It never gets an object or a function of your server, and of an error only the code and message of a `SandboxCallError` |
| Network | None |
| Files | None, and no `import` |
| Environment | None: no variables, no `process`, nothing of Node, Workers or the browser |
| Clock | `Date` gives the time of your server at the start of the run, in UTC. It stands still until the run ends. There are no timers |
| Random numbers | `Math.random`, different in each run. Not for secrets |
| Other runs | Nothing of them. Every run starts in a fresh world. Runs of the same place share an engine, so they share its memory and can slow down or end each other |
| Other places | Nothing of them. Each has an engine of its own. They still share the server: see [Limits](#limits) and [Cloudflare Workers](#on-cloudflare-workers) |

What comes out is written by the code: `value`, `log`, and the `message` of a `fault: 'code'`. Treat it like the input of a visitor, for example when you show it on a page.

## Results

`run` never throws. `log` has what the code wrote with `host.log`: at most 50 lines of 500 characters. `cold` says that the engine had to start or to fetch the code first.

| Result | What happened |
| --- | --- |
| `ok: true` | `value` is what the function returned |
| `fault: 'code'` | The code did it. `reason` is `threw`, `no-function`, `bad-answer`, `too-many-steps`, `too-slow`, `too-many-calls`, `too-much-memory`, `too-much-text`, `never-settles` or `ended-by-host` |
| `fault: 'sandbox'` | Not the code. `reason` is `busy`, `lost` or `not-started`. The `message` is for your own log, because it can name files of your server |

You can pause a plugin after some results with `fault: 'code'`. Never do it because of `fault: 'sandbox'`.

When `call` throws a `SandboxCallError`, the code gets an error with its `code` and message. Any other error reaches the code as `unavailable`, without its text.

## Limits

| Limit | |
| --- | --- |
| `steps` | How much a run may calculate. One is about ten thousand loops or function calls. A single long operation of the language, such as a search through a huge list, counts as nothing: only the host can end it, see below |
| `memoryBytes` | Room that is reserved for the run, and the largest single piece it can ask for, from 1 to 32 MB. It is **not** the most it can use: many small pieces can take more. The hard limit is 48 MB for all runs of a place |
| `calls` | How often it may ask the app. It can ask everything at once, but the requests that your app still works on have at most 2 MB of text together. More of them end the run with `too-much-text`. Each answer has up to 2 MB, too |
| `timeMs` | Waiting for the app included. At most an hour. On Cloudflare the clock stands still while code calculates, so there it covers only waiting, and `steps` and `limits.cpu_ms` end code that calculates |

The source, the input, a request, an answer of the app and the answer of a function have at most 2 MB of text each. Runs of a place share 32 MB of room and wait up to 2 seconds for it.

Two places never share an engine. With several tenants, make the tenant a part of the `place`.

On Node, and with the engine alone, at most 8 places are there at once. `maxPlaces` changes that. A new place takes the room of one that is idle. When all of them are busy, it waits up to 2 seconds, and then the run gives `busy`. This protects the memory of your server. It is not fair by itself: one customer with many slow places can take all of them, so limit in your app how many each customer runs at once.

## Look at the code first

`listFunctions` loads the code and gives the names of its functions, without calling one. Use another place than the running version has, or bad code could end that one too:

```ts
import { listFunctions } from '@openprim/sandbox'

const found = await listFunctions(sandbox, { place: 'shop-1 greeter check', digest: 'greeter-2', code })
if (found.ok) console.log(found.value) // ['greet']
```

## A nicer `host`

`prelude` is the source of a function that takes `host` and returns what the code gets instead:

```ts
const sandbox = threadSandbox({
  prelude: `(host) => ({ cities: { of: (name) => host.call('city', name) }, log: host.log })`,
})
```

It runs beside the code, which can change it. So it protects nothing: the checks belong in `call`.

## On Cloudflare Workers

Each place runs in a Durable Object of its own. Export the class from your Worker, and use its binding:

```ts
import { objectSandbox } from '@openprim/sandbox/cloudflare'

export { SandboxObject } from '@openprim/sandbox/cloudflare'

export default {
  async fetch(request, env) {
    const sandbox = objectSandbox(env.SANDBOX)
    // sandbox.run(...) as above
  },
}
```

```jsonc
// wrangler.jsonc
{
  "compatibility_flags": ["nodejs_compat"],
  "limits": { "cpu_ms": 5000 }, // ends code that nothing else can stop
  "durable_objects": { "bindings": [{ "name": "SANDBOX", "class_name": "SandboxObject" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SandboxObject"] }]
}
```

The object stores nothing and answers no request from outside. `objectSandbox` takes `prelude`, too.

Objects are not as far apart as threads. Cloudflare can put several objects of a Worker into one isolate, and there one plugin can disturb another. It can't read anything of it.

- **Memory.** The objects of an isolate share its 128 MB. Each place takes up to 48 MB, so a few hungry ones at once can end the runs of others. Those give `lost`, which is no fault of their code. There is no `maxPlaces` here, so limit in your app how many places a customer runs at once.
- **Time.** They share its thread, too. Code that the engine can't interrupt blocks it until Cloudflare ends the object, and that gives `ended-by-host`. It happens after `limits.cpu_ms`, which needs a paid plan, or after 30 seconds without it. Keep it below `timeMs`: about 4 seconds after `timeMs`, `run` gives up on an object that is silent, and says `lost`, because nobody knows whose code it was. `cpu_ms` counts for the whole Worker, so give the sandbox a Worker of its own when the rest needs more.

## On Node

`threadSandbox` gives each place a worker thread with an empty environment. It ends a thread that is silent for 2 seconds, because some code can't be interrupted from inside. So no code calculates for longer than that at a stretch, whatever `steps` says. A thread that nobody needs for a minute ends too.

A thread takes up to 48 MB for its engine and up to 64 MB for itself. With 8 places that is about 1 GB. On a small server, set `threadSandbox({ maxPlaces: 4 })`.

If you bundle your server, the bundler may move the thread's file. Then build `@openprim/sandbox/node/thread` as an entry of its own, copy `quickjs.wasm` from this package's `dist/adapters` beside it, and give its address:

```ts
const sandbox = threadSandbox({ worker: new URL('./sandbox-thread.js', import.meta.url) })
```

## The engine alone

`quickJsEngine` from `@openprim/sandbox/quickjs` runs the code in the thread that calls. Nothing outside can end it, so some code can make your process hang. It is for tests and for hosts of your own:

```ts
import { readFile } from 'node:fs/promises'
import { quickJsEngine } from '@openprim/sandbox/quickjs'

const file = new URL(import.meta.resolve('@jitl/quickjs-wasmfile-release-sync/wasm'))
const engine = readFile(file).then((bytes) => WebAssembly.compile(bytes))
const sandbox = quickJsEngine({ loadModule: () => engine })
```

The engine is QuickJS, compiled to WebAssembly. Its two packages have to be version 0.32.0 exactly.
