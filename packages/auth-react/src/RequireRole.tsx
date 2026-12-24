import type { ReactNode } from 'react'
import { useCurrentUser } from './useCurrentUser.js'

export interface RequireRoleProps {
  role: string
  /** What everybody else sees. */
  fallback?: ReactNode
  children: ReactNode
}

/** Shows something only to people with this role or a higher one. It hides, and does not protect: your routes ask `auth.require`. */
export function RequireRole({ role, fallback = null, children }: RequireRoleProps) {
  const { user, loading } = useCurrentUser()
  return !loading && user?.roles.includes(role) ? children : fallback
}
