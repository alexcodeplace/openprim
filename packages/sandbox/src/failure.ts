import type { CodeFaultReason, SandboxFailure, SandboxFaultReason, SandboxRan } from './index.js'

const MAX_MESSAGE = 500
/** A copy, because a piece of a text keeps all of it in memory, and the code can make its message huge. */
const cut = (message: string): string =>
  (message.length > MAX_MESSAGE ? JSON.parse(JSON.stringify(message.slice(0, MAX_MESSAGE))) as string : message)

export const codeFault = (reason: CodeFaultReason, message: string): SandboxFailure =>
  ({ ok: false, fault: 'code', reason, message: cut(message) })

export const sandboxFault = (reason: SandboxFaultReason, message: string): SandboxFailure =>
  ({ ok: false, fault: 'sandbox', reason, message: cut(message) })

export const failed = (failure: SandboxFailure, { log = [], cold = false }: Partial<SandboxRan> = {}): SandboxRan & SandboxFailure =>
  ({ ...failure, log, cold })

export const LOST = 'The sandbox stopped working. The next run starts it again.'
export const TOO_SLOW = 'It took too long and was stopped.'

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error.')
