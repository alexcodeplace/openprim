import { describe, expect, it } from 'vitest'
import { system } from '@openprim/util/actor'
import { managesVendors } from './authz.js'
import * as documents from './documents/validate.js'
import * as manual from './manual/validate.js'
import * as programs from './programs/validate.js'
import * as purchase from './purchase/validate.js'
import * as settlement from './settlement/validate.js'

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const areas = {
  'orders.manage': [purchase.actor, manual.snapshotActor],
  'vendors.manage': [settlement.actor, documents.actor],
  'affiliate.manage': [programs.actor],
}

describe('who may do what', () => {
  it('counts a permission only in its own area', () => {
    for (const [area, checks] of Object.entries(areas)) {
      for (const permission of Object.keys(areas)) {
        for (const capabilities of [[permission], new Set([permission])]) {
          for (const check of checks) expect(check({ userId, capabilities }).isAdmin).toBe(permission === area)
          expect(managesVendors({ userId, capabilities })).toBe(permission === 'vendors.manage')
        }
      }
    }
  })

  it('gives no right for anything but a list or a set', () => {
    for (const capabilities of ['orders.manage vendors.manage affiliate.manage', { has: () => true }, undefined]) {
      const who = { userId, capabilities } as never
      for (const check of Object.values(areas).flat()) expect(check(who).isAdmin).toBe(false)
      expect(managesVendors(who)).toBe(false)
    }
  })

  it('takes a caller along, who may do more in the next area than in this one', () => {
    const here = purchase.actor({ userId, capabilities: ['affiliate.manage'] })
    expect([here.isAdmin, programs.actor(here).isAdmin]).toEqual([false, true])
    expect(programs.actor(purchase.actor(system)).isAdmin).toBe(true)
  })

  it('lets the system in, but not where the ID of a person is saved', () => {
    for (const check of [purchase.actor, settlement.admin, documents.actor, programs.actor]) expect(check(system).isAdmin).toBe(true)
    for (const check of [purchase.buyer, settlement.actor, settlement.staff, documents.person, programs.person]) expect(() => check(system)).toThrow()
    expect(() => purchase.actor({ userId: 'system', capabilities: [] })).toThrow()
  })

  it('keeps the key that the steps of a parcel are saved with', () => {
    const key = (who: Parameters<typeof manual.snapshotActor>[0]) => manual.actorKey(manual.snapshotActor(who))
    expect(key(system)).toBe('[null,null,null,true]')
    expect(key({ ...system, userId })).toBe(`["${userId}",null,null,true]`)
    expect(key({ userId, capabilities: ['orders.manage'] })).toBe(`["${userId}",null,null,true]`)
    expect(key({ userId, capabilities: [], vendorId: userId })).toBe(`["${userId}","${userId}",null,false]`)
    expect(key({ guestEmail: 'Ann@Example.com' })).toBe('[null,null,"ann@example.com",false]')
  })
})
