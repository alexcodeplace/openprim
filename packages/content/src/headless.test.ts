import { describe, expect, it } from 'vitest'
import { bookType } from './lifecycle.test-helpers.js'
import {
  generateContentSchema,
  type ContentSchemaSources,
} from './headless.js'
import type { ResolvedContentType } from './registry.js'
import type { ResolvedContentStatus } from './status.js'

function type(overrides:Partial<ResolvedContentType>={}):ResolvedContentType{
  return {...bookType(),origin:'db',version:1,revision:1,canonicalHash:'a'.repeat(64),...overrides}
}
function status(key:string,published=false,overrides:Partial<ResolvedContentStatus>={}):ResolvedContentStatus{
  return {
    key,label:key,published,internal:false,excludeFromSearch:!published,publiclyQueryable:published,showInAdminAll:true,showInAdminStatusFilter:true,
    dateLabel:published?'published':'lastModified',transitionInput:published?'publishedAt':'none',origin:'db',version:1,revision:1,active:true,canonicalHash:key.padEnd(64,'a').slice(0,64),...overrides,
  }
}
function sources(contentType:ResolvedContentType=type()):ContentSchemaSources{return {types:[contentType],statuses:[status('draft'),status('published',true),status('trashed')],taxonomies:[]}}
describe('description of the content types',()=>{
  it('generates deterministic actor-independent, type-identified operation metadata',async()=>{
    const first=await generateContentSchema(sources())
    const second=await generateContentSchema(sources())
    expect(first).toEqual(second)
    expect(first.version).toMatch(/^[0-9a-f]{64}$/)
    expect(first.operations).toHaveLength(15)
    expect(new Set(first.operations.map((op)=>`${op.typeKey}:${op.key}`)).size).toBe(15)
    expect(first.operations.every((op)=>op.typeKey==='book'&&typeof op.capability==='string')).toBe(true)
    expect(JSON.stringify(first)).not.toContain('reader')
    const changed=await generateContentSchema({...sources(),statuses:[status('draft'),status('published',true,{revision:2,canonicalHash:'b'.repeat(64)}),status('trashed')]})
    expect(changed.version).not.toBe(first.version)
  })

  it('keeps existing inactive types readable/editable but does not advertise create',async()=>{
    const schema=await generateContentSchema(sources(type({active:false})))
    const advertised=schema.operations.map((op)=>op.key)
    expect(advertised).toContain('get')
    expect(advertised).toContain('update')
    expect(advertised).not.toContain('create')
  })

  it('fails schema generation when exposed taxonomy/custom-field metadata has no source',async()=>{
    await expect(generateContentSchema(sources(type({taxonomies:['topic']})))).rejects.toMatchObject({code:'invalid-schema-source',field:'taxonomies'})
    await expect(generateContentSchema(sources(type({supports:[...type().supports,'customFields']})))).rejects.toMatchObject({code:'invalid-schema-source',field:'fields'})
    const withSources:ContentSchemaSources={
      ...sources(type({taxonomies:['topic'],supports:[...type().supports,'customFields']})),
      taxonomies:[{key:'topic',version:'1',schema:{type:'taxonomy'}}],
      fields:{async schemaForType(typeKey){return {typeKey,fields:[{key:'rating'}]}}},
    }
    const schema=await generateContentSchema(withSources)
    expect(JSON.stringify(schema.types[0])).toContain('rating')
  })
})
