import { useEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientProvider, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { createPreloader } from '@openprim/util/preload'
import { usePrefetchOnIntent } from '@openprim/query-react/prefetch'

function PreparedRoute() {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState('idle')
  const [attempts, setAttempts] = useState(0)
  const [preloader] = useState(() => createPreloader({ onEvent: (event) => setState(event.status) }))
  const options = useMemo(() => queryOptions({
    queryKey: ['navigation-fixture'], staleTime: 60_000, retry: false,
    queryFn: async ({ signal }) => {
      setAttempts((count) => count + 1)
      await new Promise<void>((resolve) => setTimeout(resolve, 150))
      if (signal.aborted) throw new Error('Canceled fixture request')
      return 'Prepared destination content'
    },
  }), [])
  const intent = usePrefetchOnIntent(options, { preloader })
  const query = useQuery({ ...options, enabled: open })
  useEffect(() => {
    preloader.setReady(true)
    return () => { preloader.setReady(false); preloader.clear() }
  }, [preloader])
  return <section aria-label="React preparation fixture">
    <h2>React and QueryClient</h2>
    <button {...intent} onClick={() => setOpen(true)}>Open prepared destination</button>
    <button onClick={() => { setOpen(false); void client.invalidateQueries({ queryKey: options.queryKey, refetchType: 'none' }) }}>Invalidate destination</button>
    <p data-testid="prepare-state">{state}</p><p data-testid="fetch-count">{attempts}</p>
    {open ? query.isPending ? <p role="status">Loading destination</p> : query.isError ? <p role="alert">Could not prepare destination</p> : <p data-testid="prepared-content">{query.data}</p> : null}
  </section>
}
export default function NavigationPreloadHarness() {
  const [client] = useState(() => new QueryClient())
  useEffect(() => () => client.clear(), [client])
  return <QueryClientProvider client={client}><PreparedRoute /></QueryClientProvider>
}
