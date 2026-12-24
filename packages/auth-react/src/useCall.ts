import { useCallback, useRef, useState } from 'react'

/** One call to the server at a time, whether it is running, and what went wrong with it. */
export function useCall<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const latest = useRef(call)
  latest.current = call

  const run = useCallback((...args: Args): Promise<Result> => {
    const work = (async () => {
      setPending(true)
      setError(null)
      try {
        return await latest.current(...args)
      } catch (reason: unknown) {
        const failure = reason instanceof Error ? reason : new Error(String(reason))
        setError(failure)
        throw failure
      } finally {
        setPending(false)
      }
    })()
    // It is in `error` too, so nobody has to catch it who does not wait for the call.
    work.catch(() => undefined)
    return work
  }, [])

  return { run, pending, error }
}

/** For what a client can leave out. */
export function offered<Call>(call: Call | undefined, name: string): Call {
  if (!call) throw new Error(`this AuthClient has no ${name}`)
  return call
}
