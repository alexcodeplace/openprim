import type { ReactNode } from 'react'
import { useCurrentUser } from './useCurrentUser.js'

export interface RequireCapabilityProps {
  capability: string
  /** What everybody else sees. */
  fallback?: ReactNode
  children: ReactNode
}

/** Shows something only to people who may do this. It hides, and does not protect: your routes ask `auth.require`. */
export function RequireCapability({ capability, fallback = null, children }: RequireCapabilityProps) {
  const { user, loading } = useCurrentUser()
  // Only a list, as in `can`: a text has `includes`, too.
  return !loading && Array.isArray(user?.capabilities) && user.capabilities.includes(capability) ? children : fallback
}
