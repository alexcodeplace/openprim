import type { Principal } from '@openprim/auth'
import { useAuthContext } from './AuthProvider.js'
import type { SignUpInput } from './client.js'
import { offered, useCall } from './useCall.js'

/** `signUp` gives null when the visitor has to open the link in an email first. Tell them so, whether they had an account or not. */
export function useSignUp() {
  const { client, setUser } = useAuthContext('useSignUp')
  const { run: signUp, pending, error } = useCall(async (input: SignUpInput): Promise<Principal | null> => {
    const principal = await offered(client.signUp, 'signUp').call(client, input)
    if (principal) setUser(principal)
    return principal
  })
  return { signUp, pending, error }
}
