import { useCall } from '@openprim/util/react'
import { useAuthContext } from './AuthProvider.js'

export function useSignOut() {
  const { client, setUser } = useAuthContext('useSignOut')
  const call = useCall(async (): Promise<void> => {
    await client.signOut()
    setUser(null)
  })
  return { signOut: call.run, pending: call.pending, get error() { return call.error } }
}
