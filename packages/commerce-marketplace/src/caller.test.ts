import { describe, expect, it } from 'vitest'
import { system } from '@openprim/util/actor'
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
        for (const check of checks) expect(check({ userId, capabilities: [permission] }).isAdmin).toBe(permission === area)
      }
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
