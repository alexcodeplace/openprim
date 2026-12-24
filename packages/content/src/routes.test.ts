import { describe, expect, it } from 'vitest'
import { bookType } from './lifecycle.test-helpers.js'
import type { ContentEntry, ContentTemplateRegistry, ProtectedContentRead } from './model.js'
import type { ResolvedContentType } from './registry.js'
import {
  compileContentRoutes,
  ContentRouteError,
  resolveContentRoute,
  resolveContentTemplate,
  type ContentPathLookup,
} from './routes.js'

function type(overrides:Partial<ResolvedContentType>={}):ResolvedContentType{
  return {
    ...bookType(),
    public:true,
    publiclyQueryable:true,
    rewrite:{slug:'books',feeds:true,pages:true},
    hasArchive:true,
    queryVariable:'book',
    origin:'db',version:1,revision:1,canonicalHash:'a'.repeat(64),
    ...overrides,
  }
}
const actor={userId:'reader',capabilities:['read']}
const entry=(overrides:Partial<ContentEntry>={}):ContentEntry=>({
  id:'11111111-1111-4111-8111-111111111111',slug:'child',type:'book',title:'Child',body:'secret',status:'draft',visibility:'public',publishedAt:null,
  author:'u1',terms:[],createdAt:new Date(0),updatedAt:new Date(0),parentId:'22222222-2222-4222-8222-222222222222',menuOrder:0,templateKey:null,
  excerpt:'',featuredMedia:null,commentStatus:'open',pingStatus:'open',passwordProtected:true,sticky:false,format:null,deletedAt:null,lastEditedBy:'u1',
  typeDefinitionRevision:1,statusDefinitionRevision:1,...overrides,
})

describe('content routes',()=>{
  it('compiles route precedence, bounded archive/feed pages, and hierarchical singles',()=>{
    const compiled=compileContentRoutes([type()])
    expect(compiled.match(new URL('https://example.test/books'))).toEqual({kind:'archive',typeKey:'book',page:1})
    expect(compiled.match(new URL('https://example.test/books/page/2'))).toEqual({kind:'archive',typeKey:'book',page:2})
    expect(compiled.match(new URL('https://example.test/books/feed/page/3'))).toEqual({kind:'feed',typeKey:'book',page:3})
    expect(compiled.match(new URL('https://example.test/books/parent/child'))).toEqual({kind:'single',typeKey:'book',pathSegments:['parent','child']})
    expect(compiled.match(new URL('https://example.test/books/page/0'))).toBeNull()
    expect(compiled.match(new URL('https://example.test/books/page/1000001'))).toBeNull()
    expect(compiled.canonical('book',['parent','child'])).toEqual({pathname:'/books/parent/child'})
  })

  it('prefers the most-specific registered single root regardless of input order',()=>{
    const broad=type({key:'news',rewrite:{slug:'news',feeds:true,pages:true},hasArchive:true,queryVariable:'news',canonicalHash:'b'.repeat(64)})
    const specific=type({key:'special',rewrite:{slug:'news/special',feeds:false,pages:false},hasArchive:false,queryVariable:'special',canonicalHash:'c'.repeat(64)})
    const expected={kind:'single',typeKey:'special',pathSegments:['item']}
    expect(compileContentRoutes([broad,specific]).match(new URL('https://example.test/news/special/item'))).toEqual(expected)
    expect(compileContentRoutes([specific,broad]).match(new URL('https://example.test/news/special/item'))).toEqual(expected)
  })

  it('does not reserve feed/page path segments when those route features are disabled',()=>{
    const compiled=compileContentRoutes([type({rewrite:{slug:'books',feeds:false,pages:false}})])
    expect(compiled.match(new URL('https://example.test/books/feed'))).toEqual({kind:'single',typeKey:'book',pathSegments:['feed']})
    expect(compiled.match(new URL('https://example.test/books/page/2'))).toEqual({kind:'single',typeKey:'book',pathSegments:['page','2']})
  })

  it('rejects static conflicts before activation',()=>{
    expect(()=>compileContentRoutes([
      type(),
      type({key:'story',rewrite:{slug:'books',feeds:true,pages:true},queryVariable:'story',canonicalHash:'b'.repeat(64)}),
    ])).toThrowError(ContentRouteError)
    expect(()=>compileContentRoutes([
      type(),
      type({key:'story',rewrite:{slug:'stories',feeds:true,pages:true},hasArchive:'stories',queryVariable:'book',canonicalHash:'b'.repeat(64)}),
    ])).toThrowError(expect.objectContaining({code:'route-conflict'}))
    expect(()=>compileContentRoutes([
      type({rewrite:{slug:'news',feeds:true,pages:true},hasArchive:true,queryVariable:'news'}),
      type({key:'story',rewrite:{slug:'news/feed',feeds:false,pages:false},hasArchive:true,queryVariable:'story',canonicalHash:'b'.repeat(64)}),
    ])).toThrowError(expect.objectContaining({code:'route-conflict'}))
  })

  it('propagates protected-read gating and redirects noncanonical hierarchical paths',async()=>{
    const compiled=compileContentRoutes([type()])
    const protectedRead:ProtectedContentRead={access:'passwordRequired',entry:(()=>{const {body:_,...rest}=entry();return rest})()}
    const lookup:ContentPathLookup={
      async resolve(_typeKey,path){return path.at(-1)==='child'?protectedRead:null},
      async canonicalPath(){return ['parent','child']},
    }
    expect(await resolveContentRoute(compiled,lookup,new URL('https://example.test/books/wrong/child'),actor)).toEqual({kind:'redirect',status:308,location:'/books/parent/child'})
    const resolved=await resolveContentRoute(compiled,lookup,new URL('https://example.test/books/parent/child'),actor)
    expect(resolved).toMatchObject({kind:'single',content:{access:'passwordRequired'}})
    if(resolved.kind==='single'&&resolved.content.access==='passwordRequired')expect('body' in resolved.content.entry).toBe(false)
    expect(await resolveContentRoute(compiled,lookup,new URL('https://example.test/books/page/1'),actor)).toEqual({kind:'redirect',status:308,location:'/books'})
  })

  it('supports canonical query-variable singles when rewrite routing is disabled',async()=>{
    const queryType=type({rewrite:false,hasArchive:false,queryVariable:'book'})
    const compiled=compileContentRoutes([queryType])
    expect(compiled.match(new URL('https://example.test/?book=parent%2Fchild'))).toEqual({kind:'single',typeKey:'book',pathSegments:['parent','child']})
    expect(compiled.canonical('book',['parent','child'])).toEqual({pathname:'/',search:'?book=parent%2Fchild'})
    const lookup:ContentPathLookup={async resolve(){return {access:'granted',entry:entry({passwordProtected:false})}},async canonicalPath(){return ['parent','child']}}
    expect(await resolveContentRoute(compiled,lookup,new URL('https://example.test/?book=parent%2Fchild'),actor)).toMatchObject({kind:'single'})
  })

  it('resolves entry override/default templates and rejects inactive/cross-type/stale entries',()=>{
    const contentType=type({defaultTemplateKey:'default',template:[{type:'heading'}],templateLock:'all'})
    const registry:ContentTemplateRegistry={
      version:'templates-v1',
      resolve(typeKey,key){
        if(typeKey!=='book')return undefined
        if(key==='default')return {key,label:'Default',typeKeys:['book'],active:true,version:'1'}
        if(key==='special')return {key,label:'Special',typeKeys:['book'],active:true,version:'1'}
        if(key==='inactive')return {key,label:'Inactive',typeKeys:['book'],active:false,version:'1'}
        return undefined
      },
      list(){return []},
    }
    expect(resolveContentTemplate(registry,contentType,{kind:'archive',typeKey:'book',page:1})).toEqual({templateKey:'default',lockedBlocks:[{type:'heading'}]})
    expect(resolveContentTemplate(registry,contentType,{kind:'single',typeKey:'book',pathSegments:['x']},entry({templateKey:'special'}))).toMatchObject({templateKey:'special'})
    expect(()=>resolveContentTemplate(registry,contentType,{kind:'single',typeKey:'book',pathSegments:['x']},entry({templateKey:'inactive'}))).toThrowError(expect.objectContaining({code:'template-resolution'}))
    expect(()=>resolveContentTemplate(registry,contentType,{kind:'single',typeKey:'book',pathSegments:['x']},entry({type:'story'}))).toThrowError(expect.objectContaining({code:'template-resolution'}))
    expect(()=>resolveContentTemplate(registry,contentType,{kind:'single',typeKey:'book',pathSegments:['x']},entry({typeDefinitionRevision:2}))).toThrowError(expect.objectContaining({code:'template-resolution'}))
  })
})
