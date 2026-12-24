import type { Principal, SignInCredentials } from '@openprim/auth'
import { useAuthContext } from './AuthProvider.js'
import { useCall } from './useCall.js'

export function useSignIn() {
  const { client, setUser } = useAuthContext('useSignIn')
  const { run: signIn, pending, error } = useCall(async (creds: SignInCredentials): Promise<Principal> => {
    const principal = await client.signIn(creds)
    setUser(principal)
    return principal
  })
  return { signIn, pending, error }
}
