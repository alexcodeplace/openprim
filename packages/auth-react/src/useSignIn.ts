import type { Principal, SignInCredentials } from '@openprim/auth'
import { useCall } from '@openprim/util/react'
import { useAuthContext } from './AuthProvider.js'

export function useSignIn() {
  const { client, setUser } = useAuthContext('useSignIn')
  const call = useCall(async (creds: SignInCredentials): Promise<Principal> => {
    const principal = await client.signIn(creds)
    setUser(principal)
    return principal
  })
  return { signIn: call.run, pending: call.pending, get error() { return call.error } }
}
