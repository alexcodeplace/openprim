import { describe, expect, it } from 'vitest'
import { authorizeContentAction, resolveRequiredContentCapabilities, ContentAuthorizationError } from './authz.js'
import type { ResolvedContentType } from './registry.js'
import type { ResolvedContentStatus } from './status.js'

describe('content authz', () => {
  it('resolves ownership/status-sensitive capabilities from trusted entry metadata', () => {
    const type={capabilities:{
      manageType:'manage_type',migrateAll:'migrate_all',manageTerms:'manage_terms',create:'create',read:'read',readPrivate:'read_private',readProtected:'read_protected',
      editOwn:'edit_own',editOthers:'edit_others',editPrivate:'edit_private',editPublished:'edit_published',publish:'publish',
      deleteOwn:'delete_own',deleteOthers:'delete_others',deletePrivate:'delete_private',deletePublished:'delete_published',
    }} as ResolvedContentType
    const status={key:'published',published:true} as ResolvedContentStatus
    const actor={userId:'u1',capabilities:['edit_own','edit_private','edit_published']}
    const entry={id:'e1',author:'u1',status:'published',visibility:'private' as const}
    expect(resolveRequiredContentCapabilities({actor,type,status,operation:'edit',entry})).toEqual(['editOwn','editPrivate','editPublished'])
    expect(()=>authorizeContentAction({actor,type,status,operation:'edit',entry})).not.toThrow()
  })

  it('fails closed when status metadata is missing/mismatched or mapped capability is absent', () => {
    const type={capabilities:{
      manageType:'manage_type',migrateAll:'migrate_all',manageTerms:'manage_terms',create:'create',read:'read',readPrivate:'read_private',readProtected:'read_protected',
      editOwn:'edit_own',editOthers:'edit_others',editPrivate:'edit_private',editPublished:'edit_published',publish:'publish',
      deleteOwn:'delete_own',deleteOthers:'delete_others',deletePrivate:'delete_private',deletePublished:'delete_published',
    }} as ResolvedContentType
    const actor={userId:'u1',capabilities:[]}
    const entry={id:'e1',author:'u1',status:'published',visibility:'public' as const}
    expect(()=>authorizeContentAction({actor,type,operation:'edit',entry})).toThrow(ContentAuthorizationError)
    expect(()=>authorizeContentAction({actor,type,status:{key:'draft'} as ResolvedContentStatus,operation:'edit',entry})).toThrow(ContentAuthorizationError)
  })
})
