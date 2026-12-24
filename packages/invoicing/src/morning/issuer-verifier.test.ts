import { describe, expect, it, vi } from 'vitest'
import { morningVerifier } from './index.js'

describe('Morning issuer verification', () => {
  it('uses the existing token exchange without submitting any document or retaining the token', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ token: 'example-token' }))
    const adapter = morningVerifier({ fetch: fetcher, baseUrl: 'https://issuer.example/api', tokenPath: '/token' })
    const result = await adapter.verify({ apiUser: 'example-user', apiPass: 'example-test-value' })
    expect(adapter.provider).toBe('morning')
    expect(result.credentialRef).toMatch(/^morning:[a-f0-9]{64}$/)
    expect(JSON.stringify(result)).not.toContain('example-token')
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, options] = fetcher.mock.calls[0]!
    expect(url).toBe('https://issuer.example/api/token')
    expect(options?.method).toBe('POST')
    expect(JSON.parse(String(options?.body))).toEqual({ id: 'example-user', secret: 'example-test-value' })
  })

  it('rejects malformed credentials without a network call and redacts provider rejection', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: 'provider-private-detail' }, { status: 401 }))
    const adapter = morningVerifier({ fetch: fetcher })
    await expect(adapter.verify({ apiUser: '', apiPass: '' })).rejects.toMatchObject({ code: 'ISSUER_INVALID_INPUT' })
    expect(fetcher).not.toHaveBeenCalled()
    await expect(adapter.verify({ apiUser: 'example-user', apiPass: 'example-test-value' }))
      .rejects.toMatchObject({ code: 'ISSUER_VERIFICATION_FAILED', message: 'ISSUER_VERIFICATION_FAILED' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
