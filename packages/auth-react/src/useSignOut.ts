import { useCall } from '@openprim/util/react'
import { useAuthContext } from './AuthProvider.js'

export function useSignOut() {
  const { client, setUser } = useAuthContext('useSignOut')
  const { run: signOut, pending, error } = useCall(async (): Promise<void> => {
    await client.signOut()
    setUser(null)
  })
  return { signOut, pending, error }
}
