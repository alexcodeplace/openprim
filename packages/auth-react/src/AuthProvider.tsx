import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { Principal } from '@openprim/auth'
import type { AuthClient } from './client.js'
import { AuthProviderError } from './errors.js'

export interface AuthContextValue {
  client: AuthClient
  user: Principal | null
  loading: boolean
  error: Error | null
  reload: () => void
  setUser: (user: Principal | null) => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuthContext(hook: string): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new AuthProviderError(hook)
  return ctx
}

export interface AuthProviderProps {
  client: AuthClient
  /**
   * The user that your server found for this page, or null when nobody is signed in. The page then starts with it and asks nothing.
   * Without it the provider asks `getCurrentUser` when it appears.
   */
  initialUser?: Principal | null
  children: ReactNode
}

/** Holds the current user, and asks for it on mount unless the server knew it already. */
export function AuthProvider({ client, initialUser, children }: AuthProviderProps) {
  const [user, setUser] = useState<Principal | null>(initialUser ?? null)
  const [known] = useState(initialUser !== undefined)
  const [loading, setLoading] = useState(!known)
  const [error, setError] = useState<Error | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const clientRef = useRef(client)
  clientRef.current = client

  const reload = useCallback(() => {
    setReloadToken((t) => t + 1)
  }, [])

  useEffect(() => {
    if (known && reloadToken === 0) return
    let cancelled = false
    setLoading(true)
    setError(null)

    void clientRef.current
      .getCurrentUser()
      .then((principal) => {
        if (!cancelled) {
          setUser(principal)
          setLoading(false)
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e : new Error(String(e)))
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [known, reloadToken])

  const value = useMemo(
    () => ({
      client,
      user,
      loading,
      error,
      reload,
      setUser,
    }),
    [client, user, loading, error, reload],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
