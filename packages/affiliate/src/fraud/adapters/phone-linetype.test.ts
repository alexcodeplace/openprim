import { afterEach, expect, it, vi } from 'vitest'
import type { SignupCtx } from '../types.js'
import { phoneLinetypeAdapter } from './phone-linetype.js'

afterEach(() => { vi.unstubAllGlobals() })

const signup = { refereeUserId: 'user', refereeEmail: 'user@example.com', refereePhone: '+15005550006' } as SignupCtx
const config = { enabled: true, params: { twilioAccountSid: 'synthetic-sid', twilioAuthToken: 'synthetic-token' } }

it('flags a number that is not from a phone line', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ line_type_intelligence: { type: 'voip' } })))
  expect(await phoneLinetypeAdapter.evaluate(signup, config)).toMatchObject({ action: 'flag', codes: ['VOIP_PHONE_NUMBER'] })
})

it('does not follow a redirect, so the token stays with Twilio', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.invalid/' } }))
  vi.stubGlobal('fetch', request)
  expect(await phoneLinetypeAdapter.evaluate(signup, config)).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]![1]?.redirect).toBe('manual')
})
