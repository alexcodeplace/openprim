import type { Principal } from '@openprim/auth'
import { useCall } from '@openprim/util/react'
import { useAuthContext } from './AuthProvider.js'
import { offered, type SignUpInput } from './client.js'

/** `signUp` gives null when the visitor has to open the link in an email first. Tell them so, whether they had an account or not. */
export function useSignUp() {
  const { client, setUser } = useAuthContext('useSignUp')
  const call = useCall(async (input: SignUpInput): Promise<Principal | null> => {
    const principal = await offered(client.signUp, 'signUp').call(client, input)
    if (principal) setUser(principal)
    return principal
  })
  return { signUp: call.run, pending: call.pending, get error() { return call.error } }
}
