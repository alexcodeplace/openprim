import { readFile } from 'node:fs/promises'
import { parentPort, type MessagePort } from 'node:worker_threads'
import { createEngine } from '../engine.js'
import type { FromThread, ToThread } from './thread-messages.js'

/*
 * Runs in a thread of its own, one for each place. It knows nothing of the app: whatever the code asks for goes to the other
 * side as text. The main thread has no port, so importing this file there does nothing.
 */

let compiled: Promise<WebAssembly.Module> | undefined
/** The build puts the engine beside this file. */
const loadModule = () => (compiled ??= readFile(new URL('./quickjs.wasm', import.meta.url))
  .then((bytes) => WebAssembly.compile(bytes))
  .catch((error: unknown) => {
    // So that the next run tries again.
    compiled = undefined
    throw error
  }))

function serve(port: MessagePort): void {
  const runText = createEngine(loadModule)
  const questions = new Map<number, { readonly run: number; readonly settle: (text: string | null) => void }>()
  let last = 0

  const say = (message: FromThread) => port.postMessage(message)
  const ask = (run: number, request: string | null) => new Promise<string>((resolve, reject) => {
    last += 1
    questions.set(last, { run, settle: (text) => (text === null ? reject(new Error('The app gave no answer.')) : resolve(text)) })
    say({ type: 'ask', run, question: last, request })
  })

  port.on('message', (message: ToThread) => {
    if (message.type === 'ping') {
      say({ type: 'pong' })
    } else if (message.type === 'answer') {
      questions.get(message.question)?.settle(message.text)
      questions.delete(message.question)
    } else {
      const { run, job } = message
      void runText(job, { code: () => ask(run, null), call: (request) => ask(run, request) }).then((result) => {
        // The app may never answer some of them.
        for (const [question, asked] of questions) if (asked.run === run) questions.delete(question)
        say({ type: 'done', run, result })
      })
    }
  })
}

if (parentPort) serve(parentPort)
