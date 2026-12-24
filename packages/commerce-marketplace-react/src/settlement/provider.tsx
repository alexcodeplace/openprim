import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useErrorOnScreen } from '@openprim/util/react'
import { stopped } from '../calls.js'
import type { VendorWorkspace, VendorWorkspaceBinding, VendorSettlementProviderProps } from './types.js'
import { VendorBindingError, safeError, invalid } from './errors.js'
import { reviveVendorWorkspace } from './revive.js'
import * as input from './input.js'
import * as v from './value.js'

const Context = createContext<VendorWorkspaceBinding | null>(null)
interface Display { data: VendorWorkspace | null; pending: boolean; needsReload: boolean; error: VendorBindingError | null }
function owned(value: unknown, userId: string): VendorWorkspace {
  const data = reviveVendorWorkspace(value)
  if (data.profile !== null && data.profile.ownerUserId !== userId) invalid()
  return data
}
function Session(props: VendorSettlementProviderProps): ReactElement {
  const { client, userId, children } = props
  if (!client || ['read', 'apply', 'saveShipping', 'requestPayout', 'cancelPayout', 'mature'].some(key => typeof client[key as keyof typeof client] !== 'function')) invalid()
  const [display, setDisplay] = useState<Display>(() => ({ data: props.initialData == null ? null : owned(props.initialData, userId), pending: false, needsReload: false, error: null }))
  const current = useRef(display); current.current = display
  const onScreen = useErrorOnScreen()
  const mounted = useRef(true), generation = useRef(0), running = useRef(false)
  const transport = useRef(client), settledClient = useRef(client)
  if (transport.current !== client) { transport.current = client; generation.current++; running.current = false }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++ } }, [])
  useEffect(() => {
    if (settledClient.current === client) return
    settledClient.current = client
    const next = { ...current.current, pending: false, needsReload: true, error: null }
    current.current = next; setDisplay(next)
  }, [client])
  const actions = useMemo(() => {
    /** `prepare` checks the input, and gives back what asks the server. What goes wrong is in `error`, and thrown. */
    const run = (read: boolean, prepare: () => () => Promise<unknown>): Promise<VendorWorkspace> => onScreen.run(async () => {
      if (!mounted.current || transport.current !== client) throw stopped()
      let ask: () => Promise<unknown>
      try {
        if (running.current) throw new VendorBindingError('SELLER_BINDING_BUSY')
        if (!read && (current.current.needsReload || settledClient.current !== client)) throw new VendorBindingError('SELLER_BINDING_REFRESH_REQUIRED')
        ask = prepare()
      } catch (reason) {
        const error = safeError(reason)
        const next = { ...current.current, error }
        current.current = next; setDisplay(next)
        throw error
      }
      running.current = true
      const epoch = ++generation.current
      const active = () => mounted.current && generation.current === epoch && transport.current === client
      setDisplay(value => ({ ...value, pending: true, error: null }))
      try {
        const data = owned(await ask(), userId)
        if (!active()) throw stopped()
        const next = { data, pending: false, needsReload: false, error: null }
        current.current = next; setDisplay(next)
        return reviveVendorWorkspace(data)
      } catch (reason) {
        if (!active()) throw stopped()
        const error = safeError(reason)
        const next = { ...current.current, pending: false, needsReload: !read || current.current.needsReload, error }
        current.current = next; setDisplay(next)
        throw error
      } finally { if (active()) running.current = false }
    }, error => current.current.error === error)
    return {
      reload: (value = {}) => run(true, () => { const request = input.readInput(value); return () => client.read(request) }),
      apply: value => run(false, () => { const request = input.application(value); return () => client.apply(request) }),
      saveShipping: value => run(false, () => { const request = input.shipping(value); return () => client.saveShipping(request) }),
      requestPayout: value => run(false, () => { const request = input.payout(value); return () => client.requestPayout(request) }),
      cancelPayout: value => run(false, () => { const id = v.uuid(value); return () => client.cancelPayout(id) }),
      mature: value => run(false, () => { const currency = v.currency(value); return () => client.mature(currency) }),
    } satisfies Partial<VendorWorkspaceBinding>
  }, [client, userId, onScreen])
  const value = useMemo<VendorWorkspaceBinding>(() => ({ ...display, ...actions, needsReload: display.needsReload || settledClient.current !== client,
    data: display.data === null ? null : reviveVendorWorkspace(display.data), get error() { return onScreen.use(display.error) } }), [display, client, actions, onScreen])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function VendorSettlementProvider(props: VendorSettlementProviderProps): ReactElement {
  const userId = v.uuid(props.userId), scopeKey = v.text(props.scopeKey, 256)
  return <Session key={JSON.stringify([userId, scopeKey])} {...props} userId={userId} />
}
export function useVendorSettlement(): VendorWorkspaceBinding {
  const value = useContext(Context)
  if (!value) throw new VendorBindingError('SELLER_BINDING_PROVIDER_MISSING')
  return value
}
