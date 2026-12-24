import { describe, expect, it } from 'vitest'
import { assertCan, can, isPermissionDeniedError, PermissionDeniedError, system, type Actor } from './actor.js'
import { publicError } from './errors.js'

const editor: Actor = { userId: 'ann', capabilities: ['content.read', 'content.publish'] }

describe('can', () => {
  it('knows only what is on the list, by its whole name', () => {
    expect(can(editor, 'content.publish')).toBe(true)
    for (const other of ['content', 'content.*', 'content.delete', '', 'constructor']) expect(can(editor, other)).toBe(false)
    expect(can({ userId: 'bob', capabilities: ['*'] }, 'content.read')).toBe(false)
  })

  it('takes a list or a set, and nothing from anything else', () => {
    expect(can({ userId: 'ann', capabilities: new Set(['content.publish']) }, 'content.publish')).toBe(true)
    const others = ['content.publish', 'xcontent.publishx', { includes: () => true }, { has: () => true }, { 'content.publish': true }, new Map([['content.publish', 1]]), [['content.publish']], null, undefined, true]
    for (const capabilities of others) {
      const actor = { userId: 'ann', capabilities } as unknown as Actor
      expect(can(actor, 'content.publish'), String(capabilities)).toBe(false)
      expect(() => assertCan(actor, 'content.publish')).toThrow(PermissionDeniedError)
    }
  })

  it('lets the system do everything, also for one team', () => {
    expect(can(system, 'users.manage')).toBe(true)
    expect(can({ ...system, tenantId: 'acme' }, 'users.manage')).toBe(true)
    expect(Object.isFrozen(system)).toBe(true)
  })

  it('takes nobody for the system who only looks like it', () => {
    const copies: Actor[] = [
      { userId: 'system', capabilities: [] },
      JSON.parse(JSON.stringify({ ...system, system: true, '@openprim/util.system': true, 'Symbol(@openprim/util.system)': true })) as Actor,
    ]
    for (const actor of copies) expect(can(actor, 'content.read')).toBe(false)
  })
})

describe('assertCan', () => {
  it('throws what a visitor may know, without the name of the permission', () => {
    expect(() => assertCan(editor, 'content.read')).not.toThrow()
    const denied = (() => { try { assertCan(editor, 'users.manage') } catch (error) { return error } })()
    expect(denied).toBeInstanceOf(PermissionDeniedError)
    expect(denied).toMatchObject({ capability: 'users.manage' })
    expect(isPermissionDeniedError(denied)).toBe(true)
    expect(publicError(denied)).toEqual({ code: 'PERMISSION_DENIED', status: 403, fields: [] })
    for (const other of [null, 'PERMISSION_DENIED', new Error('PERMISSION_DENIED')]) expect(isPermissionDeniedError(other)).toBe(false)
  })
})
