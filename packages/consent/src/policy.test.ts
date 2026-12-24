import { describe, expect, it } from 'vitest'
import { generatePrivacyPolicy, type PrivacyPolicyInput } from './policy.js'

const baseInput: PrivacyPolicyInput = {
  siteName: 'Acme',
  contactEmail: 'privacy@acme.test',
  jurisdiction: 'EU',
  dataCollected: ['email', 'usage analytics'],
  thirdParties: [{ name: 'AnalyticsCo', purpose: 'traffic measurement' }],
  cookies: [{ name: 'session', purpose: 'login', durationDays: 7 }],
}

describe('generatePrivacyPolicy', () => {
  it('includes site identity, contact, collected data, and cookies', () => {
    const md = generatePrivacyPolicy(baseInput)
    expect(md).toContain('Acme')
    expect(md).toContain('privacy@acme.test')
    expect(md).toContain('email')
    expect(md).toContain('usage analytics')
    expect(md).toContain('session')
    expect(md).toContain('traffic measurement')
  })

  it('omits optional sections when not provided', () => {
    const md = generatePrivacyPolicy({
      siteName: 'Solo',
      contactEmail: 'a@b.co',
      dataCollected: ['name'],
    })
    expect(md).toContain('Solo')
    expect(md).not.toContain('Third Parties')
  })
})
