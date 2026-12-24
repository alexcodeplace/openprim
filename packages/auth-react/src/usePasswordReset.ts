import { useCall } from '@openprim/util/react'
import { useCallback } from 'react'
import { useAuthContext } from './AuthProvider.js'
import { offered } from './client.js'

export function usePasswordReset() {
  const { client } = useAuthContext('usePasswordReset')
  const { run, pending, error } = useCall(async (step: 'request' | 'reset', first: string, password: string = ''): Promise<void> => {
    if (step === 'request') await offered(client.requestPasswordReset, 'requestPasswordReset').call(client, first)
    else await offered(client.resetPassword, 'resetPassword').call(client, first, password)
  })
  const request = useCallback((email: string) => run('request', email), [run])
  const reset = useCallback((token: string, newPassword: string) => run('reset', token, newPassword), [run])
  return { request, reset, pending, error }
}
