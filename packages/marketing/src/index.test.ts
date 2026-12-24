import { describe, expect, it } from 'vitest'
import {
  UnsupportedOperation,
  requireCapability,
  type MarketingAdapter,
  type MarketingSupports,
} from './index.js'

function fakeAdapter(supports: MarketingSupports): MarketingAdapter {
  return {
    name: 'fake',
    supports,
    async upsertContact() {},
    async removeContact() {},
    async tagContact() {},
    async createList() {
      return { id: 'l1', name: 'List' }
    },
    async lists() {
      return []
    },
    async createCampaign(input) {
      return { ...input, id: 'c1' }
    },
    async sendCampaign() {
      return { sent: [], refused: [] }
    },
    async campaignStats() {
      return { opens: 0, clicks: 0, bounces: 0, unsubs: 0 }
    },
    async syncSuppression() {
      return []
    },
  }
}

describe('requireCapability', () => {
  it('throws UnsupportedOperation when the capability flag is false', () => {
    const adapter = fakeAdapter({ segments: false, scheduling: true, automation: false })
    expect(() => requireCapability(adapter, 'segments')).toThrow(UnsupportedOperation)
    expect(() => requireCapability(adapter, 'segments')).toThrow(/segments/)
  })

  it('says what to use instead when the adapter knows', () => {
    const adapter = { ...fakeAdapter({ segments: false, scheduling: false, automation: false }), unsupported: { segments: 'use a list' } }
    expect(() => requireCapability(adapter, 'segments')).toThrow(expect.objectContaining({ name: 'UnsupportedOperation', capability: 'segments', message: 'use a list' }))
    expect(() => requireCapability(adapter, 'scheduling')).toThrow(/does not support capability: scheduling/)
  })
})

describe('UnsupportedOperation', () => {
  it('names the unsupported capability', () => {
    const err = new UnsupportedOperation('automation')
    expect(err.name).toBe('UnsupportedOperation')
    expect(err.capability).toBe('automation')
  })
})
