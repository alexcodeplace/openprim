import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useErrorOnScreen } from '@openprim/util/react'
import type { ProgramBindingState, ProgramProviderProps, ProgramWorkspace } from './types.js'
import { ProgramBindingError, invalid, isProgramBindingError, stopped, type ProgramBindingErrorCode } from './errors.js'
import { reviveProgramWorkspace } from './revive.js'
import { assertWorkspaceContinuity } from './continuity.js'
import * as input from './input.js'
import * as v from './value.js'

const Context = createContext<ProgramBindingState | null>(null)
interface Display { data: ProgramWorkspace | null; pending: boolean; needsReload: boolean; error: ProgramBindingError | null }
function owned(value: unknown, userId: string, previous: ProgramWorkspace | null): ProgramWorkspace {
  const data = reviveProgramWorkspace(value)
  if (data.ownerUserId !== userId) invalid()
  assertWorkspaceContinuity(previous, data)
  return data
}
function Session({ client, userId, initialData, children }: ProgramProviderProps): ReactElement {
  const [display, setDisplay] = useState<Display>(() => ({ data: initialData == null ? null : owned(initialData, userId, null), pending: false, needsReload: false, error: null }))
  const current = useRef(display), mounted = useRef(true), generation = useRef(0), running = useRef(false)
  const onScreen = useErrorOnScreen()
  const transport = useRef(client), settled = useRef(client), pendingIntent = useRef<string | null>(null)
  current.current = display
  if (transport.current !== client) { transport.current = client; generation.current++; running.current = false }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; running.current = false } }, [])
  useEffect(() => {
    if (settled.current === client) return
    settled.current = client
    const next = { ...current.current, pending: false, needsReload: current.current.needsReload || current.current.data !== null || pendingIntent.current !== null, error: null }
    current.current = next; setDisplay(next)
  }, [client])
  const actions = useMemo<Omit<ProgramBindingState, 'data' | 'pending' | 'needsReload' | 'error'>>(() => {
    const show = (next: Display) => { current.current = next; setDisplay(next) }
    const safe = (error: unknown, code: ProgramBindingErrorCode) => isProgramBindingError(error) ? error : new ProgramBindingError(code)
    const impossible = () => new ProgramBindingError('PROGRAM_BINDING_INVALID_STATE')
    /** `prepare` checks the input, and gives back what asks the server. `change` says which change it is. What goes wrong is in `error`, and thrown. */
    const run = (prepare: () => { ask(): Promise<unknown>; change?: string }): Promise<ProgramWorkspace> => onScreen.run(async () => {
      if (!mounted.current || transport.current !== client || settled.current !== client) throw stopped()
      let step: ReturnType<typeof prepare>
      try {
        if (running.current) throw new ProgramBindingError('PROGRAM_BINDING_BUSY')
        step = prepare()
        if (step.change !== undefined && (current.current.needsReload || (pendingIntent.current !== null && pendingIntent.current !== step.change))) throw impossible()
      } catch (reason) {
        const error = safe(reason, 'PROGRAM_BINDING_INVALID_WIRE')
        show({ ...current.current, error })
        throw error
      }
      running.current = true
      const ticket = ++generation.current
      const active = () => mounted.current && ticket === generation.current && transport.current === client
      if (step.change !== undefined) pendingIntent.current = step.change
      show({ ...current.current, pending: true, error: null })
      try {
        const data = owned(await step.ask(), userId, current.current.data)
        if (!active()) throw stopped()
        if (step.change !== undefined) pendingIntent.current = null
        show({ data, pending: false, needsReload: false, error: null })
        return reviveProgramWorkspace(data)
      } catch (reason) {
        if (!active()) throw stopped()
        const error = safe(reason, 'PROGRAM_BINDING_TRANSPORT')
        show({ ...current.current, pending: false, needsReload: current.current.needsReload || step.change !== undefined, error })
        throw error
      } finally { if (active()) running.current = false }
    }, error => current.current.error === error)
    return { reload: value => run(() => { const request = input.read(value); return { ask: () => client.read(request) } }),
      enroll: value => run(() => { const request = input.enroll(value); return { ask: () => client.enroll(request), change: v.serialized(['enroll', request]) } }),
      createLink: value => run(() => {
        const request = input.link(value), data = current.current.data
        if (!data?.programs.some(item => item.programKey === request.programKey && item.kind === request.kind)
          || (request.kind === 'affiliate' && data.enrollment?.status !== 'active')) throw impossible()
        return { ask: () => client.createLink(request), change: v.serialized(['link', request]) }
      }),
      setLinkActive: value => run(() => { const request = input.active(value); return { ask: () => client.setLinkActive(request), change: v.serialized(['active', request]) } }),
      requestPayout: value => run(() => {
        const request = input.payout(value), data = current.current.data
        const policy = data?.programs.find(item => item.programKey === request.programKey && item.currency === request.currency && item.accountKind === 'cash')
        const account = policy && data?.balances.find(item => item.account.purpose === policy.accountPurpose && item.account.currency === policy.currency && item.account.kind === 'cash')
        if (!policy || !account || account.account.status !== 'active') throw impossible()
        return { ask: () => client.requestPayout(request), change: v.serialized(['payout', request]) }
      }),
      cancelPayout: value => run(() => { const id = v.uuid(value); return { ask: () => client.cancelPayout(id), change: v.serialized(['cancel', id]) } }),
      mature: (key, code) => run(() => {
        const programKey = v.id(key, 64), currency = v.currency(code)
        if (!current.current.data?.programs.some(item => item.programKey === programKey && item.currency === currency)) throw impossible()
        return { ask: () => client.mature(programKey, currency), change: v.serialized(['mature', programKey, currency]) }
      }),
    }
  }, [client, userId, onScreen])
  const state = useMemo<ProgramBindingState>(() => {
    const unsettled = transport.current !== client || settled.current !== client
    return { ...actions, data: display.data === null ? null : reviveProgramWorkspace(display.data), pending: display.pending,
      needsReload: display.needsReload || (unsettled && (display.data !== null || pendingIntent.current !== null)), get error() { return onScreen.use(display.error) } }
  }, [display, client, actions, onScreen])
  return <Context.Provider value={state}>{children}</Context.Provider>
}
/** Authenticated identity is supplied by the host; changing session scope discards private prior state. */
export function ProgramProvider(props: ProgramProviderProps): ReactElement {
  const userId = v.uuid(props.userId), scopeKey = v.text(props.scopeKey, 512)
  return <Session key={`${userId}:${scopeKey}`} {...props} userId={userId} />
}
export function usePrograms(): ProgramBindingState {
  const value = useContext(Context)
  if (!value) throw new ProgramBindingError('PROGRAM_BINDING_PROVIDER_MISSING')
  return value
}
