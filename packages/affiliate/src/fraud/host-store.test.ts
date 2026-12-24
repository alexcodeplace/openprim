import { describe, expect, it, vi } from 'vitest'
import { isSelfReferral } from '../attribution.js'
import { fraudParties, type FraudUser } from './host-store.js'

const ids = { referrerUserId: 'anna', refereeUserId: 'ben' }
const user = (id: string, more: Partial<FraudUser> = {}): FraudUser => ({ id, phoneIndex: null, emailIndex: null, cardFingerprints: [], ...more })

describe('fraudParties', () => {
  it('asks once for both, whatever order they come back in', async () => {
    const users = vi.fn(async () => [user('ben', { phoneIndex: 'p2' }), user('anna', { phoneIndex: 'p1', cardFingerprints: ['c1', ''] })])
    expect(await fraudParties({ users }, ids)).toEqual({
      referrer: user('anna', { phoneIndex: 'p1', cardFingerprints: ['c1'] }), referee: user('ben', { phoneIndex: 'p2' }) })
    expect(users.mock.calls).toEqual([[['anna', 'ben']]])
  })

  it('knows nothing about a user your app does not have', async () => {
    const { referrer } = await fraudParties({ users: async () => [user('ben')] }, ids)
    expect(referrer).toMatchObject({ id: 'anna', phoneIndex: null, emailIndex: null, cardFingerprints: [] })
  })

  it.each([
    ['users', null],
    ['users.id', [user('ANNA'), user('ben')]],
    ['users.phoneIndex', [{ id: 'anna', emailIndex: null, cardFingerprints: [] }]],
    ['users.emailIndex', [{ id: 'anna', phoneIndex: null, cardFingerprints: [] }]],
    ['users.cardFingerprints', [{ id: 'anna', phoneIndex: null, emailIndex: null }]],
  ])('names what is wrong with the answer: %s', async (field, answer) => {
    await expect(fraudParties({ users: async () => answer as unknown as FraudUser[] }, ids)).rejects.toMatchObject({ field })
  })

  it('sees one person behind two accounts by the phone number, and not by two missing ones', () => {
    expect(isSelfReferral({ referrer: user('anna', { phoneIndex: 'p' }), referee: user('ben', { phoneIndex: 'p' }) })).toBe(true)
    expect(isSelfReferral({ referrer: user('anna'), referee: user('ben') })).toBe(false)
    expect(isSelfReferral({ referrer: user('anna', { phoneIndex: '' }), referee: user('ben', { phoneIndex: '' }) })).toBe(false)
    expect(isSelfReferral({ referrer: user('anna'), referee: user('anna') })).toBe(true)
  })
})
